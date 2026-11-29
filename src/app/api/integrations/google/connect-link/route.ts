import { requireUser, sameOrigin } from "@/lib/auth";
import { apiFailure } from "@/lib/api-errors";
import { appOrigin, googleConfig, redirectUri } from "@/lib/google";
import { signState } from "@/lib/crypto";
import { desktopCorsPreflight, withDesktopCors } from "@/lib/sync-auth";

export const dynamic = "force-dynamic";

/**
 * Desktop app: hands out a one-time link that starts the Google Calendar
 * connection in the SYSTEM browser. The desktop app is signed in with a Bearer
 * token, but the browser it opens has no Folio session, so the link itself
 * carries a signed, 10-minute, single-use proof of who is connecting.
 */
async function handlePOST(request: Request) {
  if (!sameOrigin(request)) {
    return Response.json({ error: "Folio blocked that request because it did not come from the Folio app. Please reload the page and try again." }, { status: 403 });
  }
  try {
    const user = await requireUser();
    const config = googleConfig();
    if (!config.configured) {
      return Response.json({
        error: "Google Calendar isn’t set up on this Folio server yet, so it can’t be connected.",
        code: "NOT_CONFIGURED",
        redirectUri: redirectUri(request),
      }, { status: 503, headers: { "Cache-Control": "no-store" } });
    }
    const body = (await request.json().catch(() => ({}))) as { write?: unknown; upgrade?: unknown };
    const token = signState({
      purpose: "google-connect",
      uid: user.id,
      write: body.write === true,
      upgrade: body.upgrade === true,
      nonce: crypto.randomUUID(),
      ts: Date.now(),
    });
    const url = new URL("/api/integrations/google/connect", appOrigin(request));
    url.searchParams.set("handoff", token);
    return Response.json({ url: url.toString() }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return apiFailure(error, "Folio couldn’t start the Google Calendar connection. Please try again in a moment.");
  }
}

export const POST = withDesktopCors(handlePOST);
export function OPTIONS(request: Request): Response { return desktopCorsPreflight(request); }
