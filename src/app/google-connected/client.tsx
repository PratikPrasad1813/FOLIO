"use client";

import { useEffect } from "react";
import { AlertTriangle, CheckCircle2, ExternalLink } from "lucide-react";
import { Logo } from "@/components/ui";

/**
 * Shown in the web browser at the end of a Google Calendar connection that was
 * started from the desktop app. It brings the person back to the app with the
 * `folio://` link (the app re-checks the connection by itself) and says
 * plainly that this tab can be closed.
 */
export function GoogleConnectedClient({ ok, title, body }: { ok: boolean; title: string; body: string }) {
  const link = `folio://google?status=${ok ? "connected" : "error"}`;

  useEffect(() => {
    if (!ok) return;
    const timer = window.setTimeout(() => { window.location.href = link; }, 600);
    return () => window.clearTimeout(timer);
  }, [ok, link]);

  return (
    <main className="gcd-wrap">
      <section className={`gcd-card ${ok ? "is-ok" : "is-error"}`} aria-labelledby="gcd-title">
        <span className="gcd-logo"><Logo compact /></span>
        <span className="gcd-status" aria-hidden="true">{ok ? <CheckCircle2 size={22} /> : <AlertTriangle size={22} />}</span>
        <h1 id="gcd-title">{title}</h1>
        <p>{body}</p>
        <a className="gcd-button" href={link}><ExternalLink size={15} aria-hidden="true" />Open the Folio app</a>
        <small>If the app didn’t come forward by itself, open it from your taskbar. You can close this tab.</small>
      </section>
    </main>
  );
}
