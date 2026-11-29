"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft, Calendar, CheckCircle2, Code2, ExternalLink, Eye, Loader2, Lock, ShieldCheck } from "lucide-react";
import { desktopApiUrl } from "@/lib/desktop/api-base";
import { isDesktopRuntime } from "@/lib/desktop/runtime";
import { describeError, friendlyHttpMessage } from "@/lib/friendly-errors";

/**
 * "Before you go to Google" — shown before anyone is sent to Google to connect
 * Google Calendar, on the web and in the desktop app.
 *
 * Folio is open source and has not finished Google's app review (called
 * verification), so Google puts a "Google hasn't verified this app" screen in
 * front of the consent. People who don't know why that appears (and the page
 * that follows — "Advanced → Go to … (unsafe)") reasonably stop there. This
 * page says plainly why it appears, exactly what to click, what Folio can and
 * cannot see, and how to undo it.
 *
 * One instance is mounted for the whole workspace (see workspace.tsx). Anything
 * can open it with `openGoogleConnectNotice()`, and the server sends people
 * who open the connect link directly to `/calendar?connect=google`, which
 * opens it too.
 *
 * Desktop: the system browser finishes the connection (the app has no Google
 * session of its own), so this page hands over a one-time link, then waits
 * and notices by itself when the connection is done.
 */

export const GOOGLE_NOTICE_EVENT = "folio:google-connect-notice";
/** Fired when the Google connection changed, so every card re-reads its status. */
export const GOOGLE_CHANGED_EVENT = "folio:google-changed";
/** Fired by the desktop deep link `folio://google` when the browser step is over. */
export const GOOGLE_RETURN_EVENT = "folio:google-return";

const REPO_URL = "https://github.com/PratikPrasad1813/FOLIO";
const SCOPES_FILE_URL = `${REPO_URL}/blob/main/src/lib/google.ts`;
const ISSUES_URL = `${REPO_URL}/issues`;
const FALLBACK_HOST = "folio-management-studio.onrender.com";
const WAIT_LIMIT_MS = 10 * 60_000;

export interface GoogleConnectOptions { write?: boolean; upgrade?: boolean }

/** The web link that starts the Google consent. `ack=1` says the person has seen this page. */
export function googleConnectUrl(options: GoogleConnectOptions = {}): string {
  const params = new URLSearchParams({ ack: "1" });
  if (options.write) params.set("write", "1");
  if (options.upgrade) params.set("upgrade", "1");
  return `/api/integrations/google/connect?${params}`;
}

/** Open the page from anywhere (a button, a link). */
export function openGoogleConnectNotice(options: GoogleConnectOptions = {}): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<GoogleConnectOptions>(GOOGLE_NOTICE_EVENT, { detail: options }));
}

function connectionHost(): string {
  try {
    return new URL(isDesktopRuntime() ? desktopApiUrl("/") : window.location.origin).host || FALLBACK_HOST;
  } catch {
    return FALLBACK_HOST;
  }
}

interface Snapshot { connected: boolean; canWrite: boolean; needsReauth: boolean }

async function readStatus(): Promise<Snapshot | null> {
  try {
    const response = await fetch("/api/integrations/google", { cache: "no-store" });
    if (!response.ok) return null;
    const data = (await response.json()) as { connected?: boolean; canWrite?: boolean; needsReauth?: boolean };
    return { connected: Boolean(data.connected), canWrite: Boolean(data.canWrite), needsReauth: Boolean(data.needsReauth) };
  } catch {
    return null;
  }
}

type OpenState = { options: GoogleConnectOptions; host: string; desktop: boolean };

export function GoogleConnectNotice() {
  const [open, setOpen] = useState<OpenState | null>(null);
  const [phase, setPhase] = useState<"read" | "waiting">("read");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pageRef = useRef<HTMLDivElement>(null);
  const before = useRef<Snapshot | null>(null);
  const waitingSince = useRef(0);
  const [timedOut, setTimedOut] = useState(false);

  const close = useCallback(() => {
    setOpen(null);
    setPhase("read");
    setBusy(false);
    setError("");
    setTimedOut(false);
  }, []);

  // Anything can open the page; the server also sends people here through /calendar?connect=google.
  useEffect(() => {
    const onOpen = (event: Event) => {
      const options = (event as CustomEvent<GoogleConnectOptions>).detail ?? {};
      setOpen({ options, host: connectionHost(), desktop: isDesktopRuntime() });
      setPhase("read");
      setError("");
      setTimedOut(false);
    };
    window.addEventListener(GOOGLE_NOTICE_EVENT, onOpen);
    const params = new URLSearchParams(window.location.search);
    if (params.get("connect") === "google") {
      openGoogleConnectNotice({ write: params.get("write") === "1", upgrade: params.get("upgrade") === "1" });
      window.history.replaceState(null, "", window.location.pathname);
    }
    return () => window.removeEventListener(GOOGLE_NOTICE_EVENT, onOpen);
  }, []);

  useEffect(() => {
    if (open) pageRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !busy) close(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, busy, close]);

  /** Desktop: has the browser step finished? Compare with how things were before. */
  const checkNow = useCallback(async () => {
    const now = await readStatus();
    const was = before.current;
    if (!now || !open) return false;
    const { write, upgrade } = open.options;
    const done =
      (!was?.connected && now.connected) ||
      (Boolean(write) && now.canWrite && !was?.canWrite) ||
      (Boolean(upgrade) && was?.needsReauth === true && !now.needsReauth);
    if (done) {
      window.dispatchEvent(new CustomEvent(GOOGLE_CHANGED_EVENT, { detail: { connected: true } }));
      close();
    }
    return done;
  }, [open, close]);

  useEffect(() => {
    if (!open || phase !== "waiting") return;
    const tick = async () => {
      if (Date.now() - waitingSince.current > WAIT_LIMIT_MS) { setTimedOut(true); return; }
      await checkNow();
    };
    const timer = window.setInterval(() => { void tick(); }, 3000);
    const onWake = () => { void checkNow(); };
    window.addEventListener("focus", onWake);
    window.addEventListener(GOOGLE_RETURN_EVENT, onWake);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onWake);
      window.removeEventListener(GOOGLE_RETURN_EVENT, onWake);
    };
  }, [open, phase, checkNow]);

  const start = useCallback(async () => {
    if (!open) return;
    setError("");
    if (!open.desktop) {
      // Web: carry on to Google in this tab. The server brings the person back to the calendar.
      window.location.assign(googleConnectUrl(open.options));
      return;
    }
    setBusy(true);
    try {
      before.current = await readStatus();
      const response = await fetch("/api/integrations/google/connect-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ write: Boolean(open.options.write), upgrade: Boolean(open.options.upgrade) }),
      });
      const body = (await response.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!response.ok || !body.url) throw new Error(body.error || friendlyHttpMessage(response.status));
      const { openUrl } = await import("@tauri-apps/plugin-opener");
      await openUrl(body.url);
      waitingSince.current = Date.now();
      setTimedOut(false);
      setPhase("waiting");
    } catch (failure) {
      const known = failure instanceof Error && failure.message && !/failed to fetch|networkerror|load failed/i.test(failure.message);
      setError(known ? (failure as Error).message : describeError(failure).message);
    } finally {
      setBusy(false);
    }
  }, [open]);

  if (!open) return null;
  const { host, desktop } = open;

  return (
    <div className="gcn-page" role="dialog" aria-modal="true" aria-labelledby="gcn-title" tabIndex={-1} ref={pageRef}>
      <div className="gcn-inner">
        <button type="button" className="gcn-back" onClick={close} disabled={busy}><ArrowLeft size={15} aria-hidden="true" />Back to Folio</button>

        <header className="gcn-head">
          <span className="gcn-mark" aria-hidden="true"><Calendar size={20} /></span>
          <h1 id="gcn-title">Google will show a warning first. Here’s what it means.</h1>
          <p className="gcn-lead">
            Folio is free, open source and <strong>not yet verified by Google</strong>. Until an app finishes Google’s review, Google puts a
            “not verified” screen in front of it, whatever the app does. The warning is about that review. It doesn’t mean Google found a problem.
          </p>
        </header>

        <div className="gcn-grid">
          <section className="gcn-steps" aria-labelledby="gcn-steps-title">
            <h2 id="gcn-steps-title">What to click on Google’s screen</h2>
            <ol>
              <li>
                <span className="gcn-num" aria-hidden="true">1</span>
                <div><strong>Choose your Google account.</strong><p>Pick the account whose calendar you want to see in Folio.</p></div>
              </li>
              <li>
                <span className="gcn-num" aria-hidden="true">2</span>
                <div><strong>Click “Advanced”.</strong><p>It’s a small link at the bottom of the warning box. Don’t press “Back to safety”. That cancels the connection.</p></div>
              </li>
              <li>
                <span className="gcn-num" aria-hidden="true">3</span>
                <div><strong>Click “Go to {host} (unsafe)”.</strong><p>Google adds the word “unsafe” to every app it hasn’t reviewed. Read the list of what Folio is asking for, then press Continue.</p></div>
              </li>
            </ol>
          </section>

          <figure className="gcn-preview" aria-label="A simplified picture of Google’s warning screen">
            <div className="gcn-shot" aria-hidden="true">
              <span className="gcn-shot-icon"><AlertTriangle size={20} /></span>
              <b>Google hasn’t verified this app</b>
              <i /><i /><i className="is-short" />
              <div className="gcn-shot-foot">
                <span className="gcn-hot"><em>1</em>Advanced</span>
                <span className="gcn-shot-btn">Back to safety</span>
              </div>
              <p className="gcn-shot-then">After you click Advanced, this appears:</p>
              <div className="gcn-shot-row">
                <span className="gcn-hot"><em>2</em>Go to {host} (unsafe)</span>
              </div>
            </div>
            <figcaption>A simplified picture. Google’s real screen looks a little different.</figcaption>
          </figure>
        </div>

        <div className="gcn-facts">
          <section aria-labelledby="gcn-why">
            <h2 id="gcn-why">Why Google shows this</h2>
            <p>
              Before an app can ask to read people’s calendars, Google reviews it. The review is called verification. It looks at things like the app’s
              privacy policy and how it handles calendar data. Folio is an independent open-source project and hasn’t completed it yet. We’d rather tell you
              than hide it.
            </p>
          </section>

          <section aria-labelledby="gcn-access">
            <h2 id="gcn-access">What Folio can and can’t see</h2>
            <ul className="gcn-list">
              <li><Eye size={16} aria-hidden="true" /><span><strong>Your calendars and their events, read-only.</strong> That’s all Folio asks for first, so it can show them next to your tasks.</span></li>
              <li><Lock size={16} aria-hidden="true" /><span><strong>Creating or editing events is off.</strong> It only turns on if you choose it later in Settings. Google then asks separately, and you’ll see this page again.</span></li>
              <li><ShieldCheck size={16} aria-hidden="true" /><span><strong>Not your Gmail, Drive, contacts or password.</strong> Folio doesn’t ask for them. Google’s access key is kept encrypted on Folio’s server so your calendar can stay up to date.</span></li>
            </ul>
          </section>

          <section aria-labelledby="gcn-undo">
            <h2 id="gcn-undo">Changing your mind</h2>
            <p>
              In Folio, open <strong>Settings → Integrations → Manage connection → Disconnect</strong>. At Google, open{" "}
              <a href="https://myaccount.google.com/permissions" target="_blank" rel="noreferrer noopener">myaccount.google.com/permissions</a>, choose Folio and remove access.
              Nothing in your Google Calendar is deleted either way.
            </p>
          </section>

          <section aria-labelledby="gcn-check">
            <h2 id="gcn-check">Check it yourself</h2>
            <p>
              Folio’s code is public, so anyone can read what it does. The Google permissions it asks for are listed in{" "}
              <a href={SCOPES_FILE_URL} target="_blank" rel="noreferrer noopener"><Code2 size={13} aria-hidden="true" />src/lib/google.ts</a>.
              Not comfortable? Skip this. Everything else in Folio works without Google Calendar.
            </p>
          </section>
        </div>

        {error && (
          <div className="gcn-alert" role="alert"><AlertTriangle size={16} aria-hidden="true" /><span>{error}</span></div>
        )}

        {phase === "read" ? (
          <div className="gcn-actions">
            <div className="gcn-buttons">
              <button type="button" className="pj-btn is-primary" onClick={() => { void start(); }} disabled={busy}>
                {busy ? <Loader2 size={15} className="spin" aria-hidden="true" /> : <ExternalLink size={15} aria-hidden="true" />}
                {busy ? "Opening…" : desktop ? "Continue in my browser" : "Continue to Google"}
              </button>
              <button type="button" className="pj-btn is-secondary" onClick={close} disabled={busy}>Not now</button>
            </div>
            <p className="gcn-hint">
              {desktop
                ? "Your web browser opens to finish connecting. Folio notices when you’re done, so you can come straight back here."
                : "You’ll leave Folio for a moment and come back to your calendar when you’re done."}
            </p>
          </div>
        ) : (
          <div className="gcn-actions gcn-waiting" role="status" aria-live="polite">
            <p className="gcn-wait-line">
              {timedOut ? <AlertTriangle size={16} aria-hidden="true" /> : <Loader2 size={16} className="spin" aria-hidden="true" />}
              {timedOut ? "Still not connected. Open a new link when you’re ready." : "Waiting for you to finish in your browser…"}
            </p>
            <div className="gcn-buttons">
              <button type="button" className="pj-btn is-primary" onClick={() => { void checkNow().then((done) => { if (!done) setError("Not connected yet. Finish the steps in your browser, then check again."); }); }}>
                <CheckCircle2 size={15} aria-hidden="true" />I’ve finished, check now
              </button>
              <button type="button" className="pj-btn is-secondary" onClick={() => { setPhase("read"); setError(""); }}>Open a new link</button>
              <button type="button" className="pj-btn is-ghost" onClick={close}>Cancel</button>
            </div>
          </div>
        )}

        <p className="gcn-foot">
          Seeing “Access blocked” with no Advanced link? Your account may not be allowed in yet. <a href={ISSUES_URL} target="_blank" rel="noreferrer noopener">Tell us on GitHub</a> and we’ll sort it out.
        </p>
      </div>
    </div>
  );
}
