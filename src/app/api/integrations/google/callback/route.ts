import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { googleAccounts, googleCalendars, users } from "@/db/schema";
import { currentUser, requestOrigin, type FolioUser } from "@/lib/auth";
import { appOrigin, decodeIdToken, exchangeCode, googleConfig, isWriteGranted, listCalendars, redirectUri } from "@/lib/google";
import { onGoogleCalendarConnected } from "@/lib/account-events";
import { openToken, sealToken, verifyState } from "@/lib/crypto";

export const dynamic = "force-dynamic";

const COOKIE = "folio_google_oauth";

/**
 * Where the person lands afterwards. Always the PUBLIC address (never the
 * server's internal 0.0.0.0:10000). A connection started from the desktop app
 * ends on a plain "return to Folio" page, because that browser has no Folio
 * session to show the calendar with.
 */
function finish(request: Request, handoff: boolean, code: string, message: string) {
  const origin = appOrigin(request);
  if (handoff) {
    // Only a fixed code travels in the address; the page words it itself.
    const done = new URL("/google-connected", origin);
    done.searchParams.set("status", code === "connected" ? "connected" : "error");
    done.searchParams.set("code", code);
    return NextResponse.redirect(done);
  }
  const target = new URL("/calendar", origin);
  target.searchParams.set("google", code);
  target.searchParams.set("message", message.slice(0, 200));
  return NextResponse.redirect(target);
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const jar = await cookies();
  const stored = verifyState(jar.get(COOKIE)?.value);
  jar.set(COOKIE, "", { path: "/", maxAge: 0 });
  const handoff = stored?.handoff === true;

  const config = googleConfig();
  if (!config.configured) return finish(request, handoff, "not_configured", "Google Calendar isn’t configured on this server.");

  // Web: the signed-in browser. Desktop: the signed state remembers who started it.
  let user: FolioUser | null = null;
  if (handoff && typeof stored?.uid === "string") {
    const [row] = await db.select().from(users).where(eq(users.id, stored.uid)).limit(1);
    user = row ?? null;
  } else {
    user = await currentUser();
  }
  if (!user) {
    if (handoff) return finish(request, true, "state_mismatch", "That connection request expired. Go back to the Folio app and try again.");
    return NextResponse.redirect(new URL(`/login?next=${encodeURIComponent("/calendar")}`, appOrigin(request)));
  }

  if (params.get("error")) return finish(request, handoff, "cancelled", params.get("error") === "access_denied" ? "You cancelled the Google Calendar connection." : `Google returned an error: ${params.get("error")}`);
  const code = params.get("code");
  if (!code) return finish(request, handoff, "missing_code", "Google didn’t return an authorization code.");
  if (!stored || stored.state !== params.get("state")) return finish(request, handoff, "state_mismatch", "That connection request expired or didn’t come from Folio. Please try again.");

  try {
    const tokens = await exchangeCode({ code, clientId: config.clientId, clientSecret: config.clientSecret, redirect: redirectUri(request), verifier: String(stored.verifier) });
    const profile = decodeIdToken(tokens.idToken);
    // Read-only calendar access does not include the Google profile, so the id token is usually
    // empty. The primary calendar's id IS the account's email address — use that to name the account.
    let live: Awaited<ReturnType<typeof listCalendars>> | null = null;
    try {
      const { authorisedClient } = await import("@/lib/google");
      live = await listCalendars(await authorisedClient({ accessToken: tokens.accessToken }));
    } catch { /* A failed listing is fine: "Sync now" seeds the calendar list later. */ }
    const primaryId = live?.items?.find((item) => item.primary)?.id;
    const email = profile.email ?? (primaryId && primaryId.includes("@") ? primaryId : "Google account");
    const googleUserId = profile.sub ?? (primaryId ? `calendar:${primaryId}` : crypto.randomUUID());
    // Prefer the scopes Google reports; fall back to what we asked for, because some
    // token responses omit the scope field and we must not silently lose access.
    const granted = tokens.scopes.length ? tokens.scopes : Array.isArray(stored.scopes) ? (stored.scopes as string[]) : [];
    const writeGranted = isWriteGranted(granted);
    const now = new Date();

    const [existing] = await db.select().from(googleAccounts).where(eq(googleAccounts.userId, user.id)).limit(1);
    const values = {
      userId: user.id,
      googleUserId,
      email,
      name: profile.name ?? "",
      picture: profile.picture ?? null,
      refreshTokenEnc: sealToken(tokens.refreshToken ?? openToken(existing?.refreshTokenEnc) ?? "") as string,
      accessTokenEnc: sealToken(tokens.accessToken),
      accessTokenExpiresAt: new Date(Date.now() + tokens.expiresIn * 1000),
      scopes: granted,
      // Only keep a previous write grant when Google didn't report scopes at all;
      // otherwise an explicit re-consent without event access must downgrade us.
      writeEnabled: writeGranted || (tokens.scopes.length === 0 && Boolean(existing?.writeEnabled)),
      connectionError: null,
      revokedAt: null,
      updatedAt: now,
    };
    const accountId = existing
      ? (await db.update(googleAccounts).set(values).where(eq(googleAccounts.id, existing.id)).returning({ id: googleAccounts.id }))[0].id
      : (await db.insert(googleAccounts).values(values).returning({ id: googleAccounts.id }))[0].id;

    // Seed the calendar list immediately so the user can pick a calendar at once.
    for (const item of live?.items ?? []) {
      const existingCalendar = await db.select({ id: googleCalendars.id }).from(googleCalendars).where(and(eq(googleCalendars.accountId, accountId), eq(googleCalendars.calendarId, item.id))).limit(1);
      const base = { accountId, userId: user.id, calendarId: item.id, summary: item.summaryOverride ?? item.summary ?? item.id, description: item.description ?? "", backgroundColor: item.backgroundColor ?? null, primary: Boolean(item.primary), selected: item.selected ?? Boolean(item.primary), visible: true, updatedAt: now };
      if (existingCalendar.length) await db.update(googleCalendars).set(base).where(eq(googleCalendars.id, existingCalendar[0].id));
      else await db.insert(googleCalendars).values(base);
    }

    if (!existing) {
      await onGoogleCalendarConnected({
        user,
        googleEmail: email,
        writeEnabled: values.writeEnabled,
        appOrigin: requestOrigin(request),
      });
    }

    return finish(request, handoff, "connected", `${email} is now connected to Folio.`);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Couldn’t complete the Google connection.";
    return finish(request, handoff, "exchange_failed", message);
  }
}
