import { desktopCorsPreflight, withDesktopCors } from "@/lib/sync-auth";
import { requireUser, sameOrigin } from "@/lib/auth";
import { GoogleError } from "@/lib/google";
import { syncAccount } from "@/lib/calendar-sync";

export const dynamic = "force-dynamic";

/**
 * Manual sync. Incremental by default (Google sync token); `?full=1` forces a
 * full resync, which is also how an expired token recovers on its own.
 */
async function handlePOST(request: Request) {
  if (!sameOrigin(request)) return Response.json({ error: "Folio blocked that request because it did not come from the Folio app. Please reload the page and try again." }, { status: 403 });
  const user = await requireUser();
  const full = new URL(request.url).searchParams.get("full") === "1";
  try {
    const summary = await syncAccount(user.id, { full });
    return Response.json({ summary });
  } catch (error) {
    if (error instanceof GoogleError && error.needsReauth) return Response.json({ error: error.message, needsReauth: true }, { status: 401 });
    console.error("Google Calendar sync failed:", error);
    return Response.json({ error: error instanceof Error ? error.message : "Couldn’t sync with Google Calendar right now." }, { status: 502 });
  }
}

/* Desktop app access: Bearer sign-in plus CORS (see src/lib/sync-auth.ts). */
export const POST = withDesktopCors(handlePOST);
export function OPTIONS(request: Request): Response { return desktopCorsPreflight(request); }
