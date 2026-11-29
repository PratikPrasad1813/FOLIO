import type { Metadata } from "next";
import { GoogleConnectedClient } from "@/app/google-connected/client";

export const metadata: Metadata = {
  title: "Google Calendar — Folio",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

/** What each outcome says. Only a fixed code arrives in the address, never free text, so nobody can craft a link that shows their own wording. */
const OUTCOMES: Record<string, { ok: boolean; title: string; body: string }> = {
  connected: { ok: true, title: "Google Calendar is connected", body: "Go back to the Folio app. Your calendar will appear there in a moment." },
  cancelled: { ok: false, title: "Google Calendar wasn’t connected", body: "You cancelled on Google’s screen, so nothing was connected. You can try again from the Folio app whenever you like." },
  expired_link: { ok: false, title: "This link has expired", body: "Connection links only work for 10 minutes. Go back to the Folio app and choose Connect Google Calendar to get a new one." },
  used_link: { ok: false, title: "This link was already used", body: "Each connection link works once. Go back to the Folio app and choose Connect Google Calendar to get a new one." },
  state_mismatch: { ok: false, title: "That request expired", body: "The connection took too long or was started somewhere else. Go back to the Folio app and try again." },
  not_configured: { ok: false, title: "Google Calendar isn’t set up here", body: "This Folio server doesn’t have Google Calendar turned on yet, so it can’t be connected." },
  missing_code: { ok: false, title: "Google didn’t finish the connection", body: "Google didn’t send back what Folio needs. Go back to the Folio app and try again." },
  exchange_failed: { ok: false, title: "Folio couldn’t finish the connection", body: "Google accepted your choice, but Folio couldn’t complete the last step. Nothing was changed. Go back to the Folio app and try again in a minute." },
};

export default async function GoogleConnectedPage({ searchParams }: { searchParams: Promise<{ status?: string; code?: string }> }) {
  const params = await searchParams;
  const known = params.code ? OUTCOMES[params.code] : undefined;
  const outcome = known ?? (params.status === "connected" ? OUTCOMES.connected : OUTCOMES.state_mismatch);
  return <GoogleConnectedClient ok={outcome.ok} title={outcome.title} body={outcome.body} />;
}
