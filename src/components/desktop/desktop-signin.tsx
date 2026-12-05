"use client";

/**
 * Dedicated Desktop Sign-In & Registration Screen.
 *
 * Designed exclusively for the Folio Desktop application:
 *   - Completely independent from web authentication. No web session
 *     cookies are ever created or read by this screen.
 *   - Email + password sign-in / registration happens 100% inside the
 *     desktop shell against the deployed API (CORS + Bearer tokens
 *     persisted in the local SQLite `local_auth` table).
 *   - Google and GitHub sign-in complete inside the SYSTEM BROWSER (the
 *     provider's own page must not be embedded), then hand the session
 *     back through the one-time handoff exchange — either via the
 *     `folio://auth?code=` deep link or by polling `/api/auth/desktop/poll`
 *     (both paths converge in `desktopExchangeHandoffCode`).
 *   - Transparent server connection & offline resilience.
 */

import { useEffect, useRef, useState, type FormEvent } from "react";
import { DESKTOP_APP_VERSION } from "@/lib/desktop-downloads";
import { Eye, EyeOff, HardDrive, Loader2, Scale, ShieldCheck } from "lucide-react";
import {
  desktopSignInWithPassword,
  desktopSignUpWithPassword,
  desktopExchangeHandoffCode,
  desktopPollOAuth,
  isNetworkError,
  openDesktopOAuth,
} from "@/lib/desktop/auth-store";
import {
  DEFAULT_DESKTOP_API_BASE,
  desktopApiBase,
  setDesktopApiBase,
} from "@/lib/desktop/api-base";

export interface DesktopSignInProps {
  reason?: "fresh" | "signed-out" | "expired";
  cachedEmail?: string;
  initialMode?: "login" | "register";
}

/** Provider glyphs rendered locally so the desktop bundle never pulls in the web marketing components. */
function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.5 0 6.7 1.2 9.2 3.6l6.9-6.9C35.9 2.4 30.5 0 24 0 14.6 0 6.5 5.4 2.6 13.2l8 6.2C12.4 13.7 17.7 9.5 24 9.5Z" />
      <path fill="#4285F4" d="M47 24.5c0-1.5-.2-3.1-.4-4.5H24v9h12.9c-.5 3-2.2 5.5-4.7 7.2l7.7 6C44.4 38 47 32.2 47 24.5Z" />
      <path fill="#FBBC05" d="M10.5 28.6A14.6 14.6 0 0 1 9.8 24c0-1.6.2-3.1.7-4.6l-8-6.2A24 24 0 0 0 0 24c0 3.9.9 7.5 2.6 10.8l7.9-6.2Z" />
      <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.7-6c-2.2 1.4-4.9 2.3-8.2 2.3-6.3 0-11.6-4.2-13.5-9.9l-7.9 6.2C6.5 42.6 14.6 48 24 48Z" />
    </svg>
  );
}

function GithubMark() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 .6C5.7.6.6 5.7.6 12c0 5 3.3 9.3 7.8 10.8.6.1.8-.2.8-.5v-2c-3.2.7-3.9-1.4-3.9-1.4-.5-1.3-1.3-1.7-1.3-1.7-1-.7.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1 1.8 2.6 1.3 3.3 1 .1-.8.4-1.3.7-1.6-2.5-.3-5.2-1.3-5.2-5.7 0-1.2.4-2.3 1.2-3.1-.1-.3-.5-1.5.1-3 0 0 1-.3 3.1 1.2a11 11 0 0 1 5.8 0c2.2-1.5 3.1-1.2 3.1-1.2.6 1.5.2 2.7.1 3 .8.8 1.2 1.9 1.2 3.1 0 4.4-2.7 5.4-5.2 5.7.4.4.8 1 .8 2.1v3.1c0 .3.2.6.8.5A11.4 11.4 0 0 0 23.4 12C23.4 5.7 18.3.6 12 .6Z" />
    </svg>
  );
}

/** 48-hex flow id — matches /api/auth/desktop/poll's `^[a-zA-Z0-9_-]{16,64}$`. */
function newOAuthFlowId(): string {
  if (typeof crypto !== "undefined" && "getRandomValues" in crypto) {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  return `flow${Math.random().toString(16).slice(2).padEnd(16, "0")}${Date.now().toString(16)}`;
}

/** "folio-management-studio.vercel.app" from "https://folio-management-studio.vercel.app". */
function hostOf(origin: string): string {
  if (!origin) return "this computer";
  try {
    return new URL(origin).host || origin;
  } catch {
    return origin;
  }
}

/** The Folio "F": ink stem and bar, with the lighter leaf. Drawn here so the desktop bundle needs no extra file. */
function FolioWatermark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 512 512" aria-hidden="true" focusable="false">
      <path className="fd-wm-ink" d="M152 152Q152 88 216 88H400V192H256V408Q256 464 200 464H152Z" />
      <path className="fd-wm-leaf" d="M288 224H400V288Q400 344 344 344H288Z" />
    </svg>
  );
}

const OAUTH_POLL_INTERVAL_MS = 2_000;
const OAUTH_POLL_TIMEOUT_MS = 10 * 60_000;

export function DesktopSignIn({
  reason = "fresh",
  cachedEmail = "",
  initialMode = "login",
}: DesktopSignInProps) {
  const [mode, setMode] = useState<"login" | "register">(initialMode);
  const [name, setName] = useState("");
  const [email, setEmail] = useState(cachedEmail);
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [isOffline, setIsOffline] = useState(
    typeof navigator !== "undefined" ? !navigator.onLine : false,
  );
  const [showServerConfig, setShowServerConfig] = useState(false);
  const [customServer, setCustomServer] = useState(desktopApiBase() || "");
  const [serverSavedNotice, setServerSavedNotice] = useState("");
  // "google" | "github" while the corresponding browser flow is in flight.
  const [oauthBusy, setOauthBusy] = useState<"google" | "github" | null>(null);
  const oauthCancelled = useRef(false);
  const [submittedOnce, setSubmittedOnce] = useState(false);

  const emailValid =
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) && email.trim().length <= 254;
  const passwordValid = password.length >= 8 && password.length <= 128;
  const nameValid = mode !== "register" || name.trim().length > 0;

  useEffect(() => {
    const handleOnline = () => setIsOffline(false);
    const handleOffline = () => setIsOffline(true);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  // Stop any in-flight OAuth poll when the screen unmounts (the session
  // gate swaps to the workspace the moment sign-in succeeds).
  useEffect(() => {
    oauthCancelled.current = false;
    return () => {
      oauthCancelled.current = true;
    };
  }, []);

  // The deep-link bridge may complete a browser sign-in started here
  // (folio://auth?code=…); surface its failures instead of leaving the
  // buttons silently stuck in their busy state.
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ message?: string }>).detail;
      if (detail?.message) {
        setError(detail.message);
        setOauthBusy(null);
        setNotice("");
      }
    };
    window.addEventListener("folio:desktop-handoff-error", handler);
    return () => window.removeEventListener("folio:desktop-handoff-error", handler);
  }, []);

  async function handleOAuth(provider: "google" | "github") {
    if (busy || oauthBusy) return;
    setError("");
    setNotice("");
    setOauthBusy(provider);
    const flowId = newOAuthFlowId();

    try {
      await openDesktopOAuth(provider, flowId);
    } catch (openError) {
      console.error("Could not open the browser for OAuth.", openError);
      setError(`Could not open your browser for ${provider === "google" ? "Google" : "GitHub"} sign-in. Please continue with email instead.`);
      setOauthBusy(null);
      return;
    }

    setNotice(
      `Finish signing in with ${provider === "google" ? "Google" : "GitHub"} in your browser — Folio picks it up automatically. Only this desktop app will be signed in.`,
    );

    const deadline = Date.now() + OAUTH_POLL_TIMEOUT_MS;
    while (!oauthCancelled.current && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, OAUTH_POLL_INTERVAL_MS));
      if (oauthCancelled.current) return;
      const code = await desktopPollOAuth(flowId);
      if (!code) continue;
      try {
        // Persists the session + emits folio:desktop-session; the gate
        // immediately mounts the workspace (or first-run onboarding).
        await desktopExchangeHandoffCode(code);
      } catch (exchangeError) {
        if (oauthCancelled.current) return;
        if (isNetworkError(exchangeError)) {
          setError("Network connection unavailable while completing sign-in. Please try again.");
        } else {
          setError(exchangeError instanceof Error ? exchangeError.message : "Could not complete the sign-in.");
        }
      }
      if (!oauthCancelled.current) setOauthBusy(null);
      return;
    }

    if (!oauthCancelled.current) {
      setOauthBusy(null);
      setNotice("");
      setError("The browser sign-in didn’t finish in time. Please try again or use email sign-in.");
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setSubmittedOnce(true);
    setError("");
    setNotice("");

    if (!emailValid || !passwordValid || !nameValid || busy) {
      if (!nameValid) setError("Please enter your name.");
      else if (!emailValid) setError("Please enter a valid email address.");
      else if (!passwordValid) setError("Password must be between 8 and 128 characters.");
      return;
    }

    setBusy(true);
    try {
      if (mode === "login") {
        await desktopSignInWithPassword(email.trim(), password);
      } else {
        await desktopSignUpWithPassword(name.trim(), email.trim(), password);
      }
      // On success, auth-store emits `folio:desktop-session` and DesktopSessionGate
      // immediately mounts the workspace.
    } catch (err) {
      if (isNetworkError(err)) {
        setIsOffline(true);
        setError("Network connection unavailable. First-time sign-in requires internet to verify credentials.");
      } else {
        setError(err instanceof Error ? err.message : "Authentication request could not be completed.");
      }
      setBusy(false);
    }
  }

  function handleSaveServer(e: FormEvent) {
    e.preventDefault();
    const ok = setDesktopApiBase(customServer);
    if (ok) {
      setCustomServer(desktopApiBase());
      setServerSavedNotice("Saved. Folio will use this address from now on.");
      setTimeout(() => setServerSavedNotice(""), 3000);
    } else {
      setError(`Please enter a full web address, for example ${DEFAULT_DESKTOP_API_BASE}`);
    }
  }

  const serverHost = hostOf(desktopApiBase());
  const anyBusy = busy || oauthBusy !== null;
  const heading =
    reason === "expired" ? "Sign in again" : mode === "login" ? "Welcome back" : "Create your account";
  const subheading =
    reason === "expired"
      ? "Your sign-in expired. Sign in to keep your workspace syncing."
      : mode === "login"
      ? "Sign in to open your workspace."
      : "Set up a private workspace on this computer.";

  return (
    <div className="fd-root">
      <style>{desktopAuthStyles}</style>

      <aside className="fd-brand" aria-label="About Folio Desktop">
        <FolioWatermark className="fd-watermark" />

        <div className="fd-brand-top">
          {/* The real app icon (the same file Tauri bundles for the window and taskbar). */}
          {/* eslint-disable-next-line @next/next/no-img-element -- static export uses plain images */}
          <img src="/folio-icon.png" alt="" width={44} height={44} className="fd-icon" draggable={false} />
          <span className="fd-wordmark">Folio</span>
        </div>

        <div className="fd-brand-main">
          <h1 className="fd-headline">Everything you’re making, close at hand.</h1>
          <p className="fd-lede">
            Your projects, tasks and Folio AI live on this computer, so Folio opens instantly and keeps working without internet.
          </p>
          <ul className="fd-facts">
            <li>
              <HardDrive size={18} aria-hidden="true" />
              <div>
                <strong>Works offline.</strong>
                <span>Your workspace is kept on this computer and syncs when you are back online.</span>
              </div>
            </li>
            <li>
              <ShieldCheck size={18} aria-hidden="true" />
              <div>
                <strong>Only this app signs in.</strong>
                <span>Signing in here never touches the sessions in your web browser.</span>
              </div>
            </li>
            <li>
              <Scale size={18} aria-hidden="true" />
              <div>
                <strong>Free and open source.</strong>
                <span>Folio is released under the Apache 2.0 licence.</span>
              </div>
            </li>
          </ul>
        </div>

        <div className="fd-brand-foot">
          <div className="fd-sync" role="status">
            <span className={`fd-dot${isOffline ? " is-offline" : ""}`} aria-hidden="true" />
            <span className="fd-sync-text">{isOffline ? "You are offline" : `Syncs with ${serverHost}`}</span>
            <button
              type="button"
              className="fd-link"
              aria-expanded={showServerConfig}
              aria-controls="fd-server-form"
              onClick={() => setShowServerConfig(!showServerConfig)}
            >
              {showServerConfig ? "Close" : "Change"}
            </button>
          </div>

          {showServerConfig && (
            <form id="fd-server-form" className="fd-server" onSubmit={handleSaveServer}>
              <label htmlFor="fd-server-input">Sync server address</label>
              <div className="fd-server-row">
                <input
                  id="fd-server-input"
                  type="url"
                  value={customServer}
                  onChange={(e) => setCustomServer(e.target.value)}
                  placeholder={DEFAULT_DESKTOP_API_BASE}
                />
                <button type="submit">Save</button>
              </div>
              {serverSavedNotice && <span className="fd-server-saved" role="status">{serverSavedNotice}</span>}
            </form>
          )}

          <span className="fd-version">Version {DESKTOP_APP_VERSION}</span>
        </div>
      </aside>

      <main className="fd-stage">
        <div className="fd-sheets">
          <div className="fd-sheet fd-sheet-back" aria-hidden="true" />
          <div className="fd-sheet fd-sheet-mid" aria-hidden="true" />

          <section className="fd-paper" aria-labelledby="fd-heading">
            <h2 id="fd-heading" className="fd-heading">{heading}</h2>
            <p className="fd-subheading">{subheading}</p>

            <div className="fd-tabs" role="tablist" aria-label="Sign in or create an account">
              <button
                type="button"
                role="tab"
                aria-selected={mode === "login"}
                className={`fd-tab${mode === "login" ? " is-active" : ""}`}
                onClick={() => {
                  setMode("login");
                  setError("");
                  setNotice("");
                }}
              >
                Sign in
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === "register"}
                className={`fd-tab${mode === "register" ? " is-active" : ""}`}
                onClick={() => {
                  setMode("register");
                  setError("");
                  setNotice("");
                }}
              >
                Create account
              </button>
            </div>

            {notice && <div className="fd-alert is-notice" role="status">{notice}</div>}
            {error && <div className="fd-alert is-error" role="alert">{error}</div>}
            {isOffline && (
              <div className="fd-alert is-warning" role="status">
                You are offline. The first sign-in needs internet. After that, Folio works without it.
              </div>
            )}

            {/* Google and GitHub finish in the system browser, then hand the session back to this app. */}
            <div className="fd-oauth">
              <button
                type="button"
                className="fd-oauth-button"
                aria-label="Continue with Google"
                disabled={anyBusy}
                onClick={() => void handleOAuth("google")}
              >
                {oauthBusy === "google" ? <Loader2 size={17} className="fd-spin" /> : <GoogleMark />}
                <span>Google</span>
              </button>
              <button
                type="button"
                className="fd-oauth-button"
                aria-label="Continue with GitHub"
                disabled={anyBusy}
                onClick={() => void handleOAuth("github")}
              >
                {oauthBusy === "github" ? <Loader2 size={17} className="fd-spin" /> : <GithubMark />}
                <span>GitHub</span>
              </button>
            </div>

            <div className="fd-divider" role="separator"><span /><b>or use your email</b><span /></div>

            <form className="fd-form" onSubmit={handleSubmit} noValidate>
              {mode === "register" && (
                <div className="fd-field">
                  <label htmlFor="desktop-name">Your name</label>
                  <input
                    id="desktop-name"
                    name="name"
                    type="text"
                    autoComplete="name"
                    required
                    maxLength={80}
                    placeholder="Alex Morgan"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    aria-invalid={submittedOnce && !nameValid}
                  />
                </div>
              )}

              <div className="fd-field">
                <label htmlFor="desktop-email">Email</label>
                <input
                  id="desktop-email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  required
                  maxLength={254}
                  placeholder="alex@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  aria-invalid={submittedOnce && !emailValid}
                />
              </div>

              <div className="fd-field">
                <label htmlFor="desktop-password">Password</label>
                <div className="fd-password">
                  <input
                    id="desktop-password"
                    name="password"
                    type={showPassword ? "text" : "password"}
                    autoComplete={mode === "register" ? "new-password" : "current-password"}
                    required
                    minLength={8}
                    maxLength={128}
                    placeholder={mode === "register" ? "At least 8 characters" : "Your password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    aria-invalid={submittedOnce && !passwordValid}
                  />
                  <button
                    type="button"
                    className="fd-eye"
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    onClick={() => setShowPassword(!showPassword)}
                  >
                    {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                  </button>
                </div>
              </div>

              <button className="fd-submit" type="submit" disabled={anyBusy}>
                {busy ? (
                  <>
                    <Loader2 size={16} className="fd-spin" />
                    <span>{mode === "login" ? "Signing in…" : "Creating your account…"}</span>
                  </>
                ) : (
                  <span>{mode === "login" ? "Sign in" : "Create account"}</span>
                )}
              </button>
            </form>
          </section>
        </div>
      </main>
    </div>
  );
}

const desktopAuthStyles = `
.fd-root {
  --fd-ink: #15101b;
  --fd-ink-2: #231a2d;
  --fd-on-ink: #f6f1fc;
  --fd-on-ink-muted: #b9aecb;
  --fd-line-on-ink: rgba(246, 241, 252, 0.13);
  --fd-paper: #fbf9fe;
  --fd-sheet-mid: #e8e0f5;
  --fd-sheet-back: #d3c7ea;
  --fd-text: #2a2332;
  --fd-muted: #685f74;
  --fd-line: #ddd5ea;
  --fd-field-border: #c9bfdb;
  --fd-mauve: #a994c6;
  --fd-focus: #7456d0;
  min-height: 100vh;
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(420px, 540px);
  background: radial-gradient(120% 90% at 0% 0%, var(--fd-ink-2) 0%, var(--fd-ink) 62%);
  color: var(--fd-on-ink);
  font-family: "DM Sans", "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif;
  -webkit-font-smoothing: antialiased;
  box-sizing: border-box;
}
.fd-root *, .fd-root *::before, .fd-root *::after { box-sizing: border-box; }
.fd-root button, .fd-root input { font: inherit; }

/* ---------- Left: what Folio Desktop is ---------- */
.fd-brand {
  position: relative;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 28px;
  padding: 44px 48px 36px 56px;
  min-width: 0;
}
.fd-watermark {
  position: absolute;
  width: min(78%, 620px);
  right: -9%;
  bottom: -16%;
  pointer-events: none;
}
.fd-wm-ink { fill: rgba(246, 241, 252, 0.045); }
.fd-wm-leaf { fill: rgba(169, 148, 198, 0.1); }
.fd-brand > :not(.fd-watermark) { position: relative; }

.fd-brand-top { display: flex; align-items: center; gap: 12px; }
.fd-icon { width: 44px; height: 44px; border-radius: 11px; display: block; }
.fd-wordmark { font-size: 20px; font-weight: 650; letter-spacing: -0.02em; }

.fd-brand-main { max-width: 520px; }
.fd-headline {
  margin: 0;
  font-family: "Folio Editorial", "Instrument Serif", Georgia, "Times New Roman", serif;
  font-style: italic;
  font-weight: 400;
  font-size: clamp(40px, 4.7vw, 64px);
  line-height: 1.03;
  letter-spacing: -0.012em;
  color: var(--fd-on-ink);
  text-wrap: balance;
}
.fd-lede {
  margin: 20px 0 0;
  max-width: 46ch;
  font-size: 15.5px;
  line-height: 1.6;
  color: var(--fd-on-ink-muted);
}
.fd-facts { list-style: none; margin: 30px 0 0; padding: 0; display: grid; gap: 18px; max-width: 46ch; }
.fd-facts li { display: grid; grid-template-columns: 20px 1fr; gap: 14px; align-items: start; }
.fd-facts svg { color: var(--fd-mauve); margin-top: 2px; }
.fd-facts strong { display: block; font-size: 14px; font-weight: 650; color: var(--fd-on-ink); }
.fd-facts span { display: block; margin-top: 2px; font-size: 13.5px; line-height: 1.5; color: var(--fd-on-ink-muted); }

.fd-brand-foot { display: grid; gap: 10px; border-top: 1px solid var(--fd-line-on-ink); padding-top: 16px; max-width: 520px; }
.fd-sync { display: flex; align-items: center; gap: 9px; font-size: 13px; color: var(--fd-on-ink-muted); min-width: 0; }
.fd-sync-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fd-dot { width: 8px; height: 8px; flex: none; border-radius: 50%; background: #7fd6a5; box-shadow: 0 0 0 3px rgba(127, 214, 165, 0.16); }
.fd-dot.is-offline { background: #f0b44c; box-shadow: 0 0 0 3px rgba(240, 180, 76, 0.18); }
.fd-link { background: none; border: 0; padding: 2px 4px; margin-left: 2px; color: #d3c6f0; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; border-radius: 4px; }
.fd-link:hover { color: #fff; }
.fd-version { font-size: 12.5px; color: #8f84a3; }

.fd-server { display: grid; gap: 7px; padding: 12px; border: 1px solid var(--fd-line-on-ink); border-radius: 10px; background: rgba(246, 241, 252, 0.04); }
.fd-server label { font-size: 12.5px; font-weight: 600; color: var(--fd-on-ink); }
.fd-server-row { display: flex; gap: 8px; }
.fd-server-row input { flex: 1; min-width: 0; height: 38px; padding: 0 12px; border-radius: 8px; border: 1px solid rgba(246, 241, 252, 0.25); background: rgba(0, 0, 0, 0.25); color: #fff; font-size: 13px; }
.fd-server-row input::placeholder { color: #8f84a3; }
.fd-server-row button { height: 38px; padding: 0 16px; border: 0; border-radius: 8px; background: var(--fd-mauve); color: #1b1424; font-weight: 650; cursor: pointer; }
.fd-server-row button:hover { background: #bba9d6; }
.fd-server-saved { font-size: 12.5px; color: #8fe0b2; }

/* ---------- Right: the top sheet of the folio ---------- */
.fd-stage { display: grid; place-items: center; padding: 36px 44px 36px 20px; overflow-y: auto; min-width: 0; }
.fd-sheets { position: relative; width: 100%; max-width: 420px; }
.fd-sheet { position: absolute; inset: 0; border-radius: 18px; }
.fd-sheet-mid { background: var(--fd-sheet-mid); transform: translate(11px, 10px) rotate(1.7deg); animation: fd-fan-mid 0.8s cubic-bezier(0.2, 0.8, 0.2, 1) 0.1s both; }
.fd-sheet-back { background: var(--fd-sheet-back); transform: translate(-9px, 7px) rotate(-2.5deg); animation: fd-fan-back 0.9s cubic-bezier(0.2, 0.8, 0.2, 1) 0.1s both; }
@keyframes fd-fan-mid { from { transform: none; } to { transform: translate(11px, 10px) rotate(1.7deg); } }
@keyframes fd-fan-back { from { transform: none; } to { transform: translate(-9px, 7px) rotate(-2.5deg); } }

.fd-paper {
  position: relative;
  padding: 32px 32px 28px;
  border-radius: 18px;
  background: var(--fd-paper);
  color: var(--fd-text);
  box-shadow: 0 30px 70px -26px rgba(0, 0, 0, 0.75);
}
.fd-heading {
  margin: 0;
  font-family: "Folio Editorial", "Instrument Serif", Georgia, "Times New Roman", serif;
  font-style: italic;
  font-weight: 400;
  font-size: 36px;
  line-height: 1.05;
  letter-spacing: -0.01em;
}
.fd-subheading { margin: 7px 0 0; font-size: 14px; line-height: 1.5; color: var(--fd-muted); }

.fd-tabs { display: flex; gap: 24px; margin: 20px 0 18px; border-bottom: 1px solid var(--fd-line); }
.fd-tab {
  margin-bottom: -1px;
  padding: 8px 0 10px;
  background: none;
  border: 0;
  border-bottom: 2px solid transparent;
  color: var(--fd-muted);
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition: color 0.15s, border-color 0.15s;
}
.fd-tab:hover { color: var(--fd-text); }
.fd-tab.is-active { color: var(--fd-text); border-bottom-color: var(--fd-focus); }

.fd-alert { margin: 0 0 14px; padding: 10px 12px; border-radius: 10px; font-size: 13px; line-height: 1.5; border: 1px solid transparent; }
.fd-alert.is-error { background: #fdeef1; border-color: #f2c4cf; color: #86182f; }
.fd-alert.is-notice { background: #f0ebfb; border-color: #d8cdf2; color: #3e2b8a; }
.fd-alert.is-warning { background: #fff5df; border-color: #efd8a2; color: #6f4500; }

.fd-oauth { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.fd-oauth-button {
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  border: 1px solid var(--fd-field-border);
  border-radius: 10px;
  background: #fff;
  color: var(--fd-text);
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s;
}
.fd-oauth-button:hover:not(:disabled) { background: #f5f0fc; border-color: var(--fd-mauve); }
.fd-oauth-button:disabled { opacity: 0.6; cursor: not-allowed; }

.fd-divider { display: flex; align-items: center; gap: 12px; margin: 16px 0; color: var(--fd-muted); font-size: 13px; }
.fd-divider span { flex: 1; height: 1px; background: var(--fd-line); }
.fd-divider b { font-weight: 500; }

.fd-form { display: grid; gap: 14px; }
.fd-field { display: grid; gap: 6px; }
.fd-field label { font-size: 13px; font-weight: 600; color: var(--fd-text); }
.fd-field input {
  width: 100%;
  height: 44px;
  padding: 0 14px;
  border: 1px solid var(--fd-field-border);
  border-radius: 10px;
  background: #fff;
  color: var(--fd-text);
  font-size: 14.5px;
  transition: border-color 0.15s, box-shadow 0.15s;
}
.fd-field input::placeholder { color: #9d94aa; }
.fd-field input:hover { border-color: #b3a6cc; }
.fd-field input:focus-visible { outline: none; border-color: var(--fd-focus); box-shadow: 0 0 0 3px rgba(116, 86, 208, 0.22); }
.fd-field input[aria-invalid="true"] { border-color: #c0364f; }
.fd-password { position: relative; }
.fd-password input { padding-right: 46px; }
.fd-eye { position: absolute; top: 4px; right: 4px; width: 36px; height: 36px; display: grid; place-items: center; border: 0; border-radius: 8px; background: none; color: var(--fd-muted); cursor: pointer; }
.fd-eye:hover { color: var(--fd-text); background: #f0eaf9; }

.fd-submit {
  height: 46px;
  margin-top: 4px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  border: 0;
  border-radius: 10px;
  background: #2a2332;
  color: #fff;
  font-size: 15px;
  font-weight: 650;
  cursor: pointer;
  transition: background 0.15s, transform 0.15s;
}
.fd-submit:hover:not(:disabled) { background: #3b3146; }
.fd-submit:active:not(:disabled) { transform: translateY(1px); }
.fd-submit:disabled { opacity: 0.65; cursor: not-allowed; }

.fd-tab:focus-visible, .fd-oauth-button:focus-visible, .fd-submit:focus-visible, .fd-eye:focus-visible { outline: 2px solid var(--fd-focus); outline-offset: 2px; }
.fd-link:focus-visible, .fd-server-row button:focus-visible, .fd-server-row input:focus-visible { outline: 2px solid #d3c6f0; outline-offset: 2px; }

.fd-spin { animation: fd-spin 1s linear infinite; }
@keyframes fd-spin { to { transform: rotate(360deg); } }

/* ---------- Smaller windows ---------- */
@media (max-width: 1060px) {
  .fd-root { grid-template-columns: minmax(0, 1fr) minmax(400px, 470px); }
  .fd-brand { padding: 36px 32px 30px 36px; }
  .fd-headline { font-size: 40px; }
  .fd-facts span { display: none; }
  .fd-stage { padding: 28px 28px 28px 8px; }
}
@media (max-width: 860px) {
  .fd-root { grid-template-columns: 1fr; }
  .fd-brand-main { display: none; }
  .fd-brand { padding: 20px 24px 8px; gap: 12px; }
  .fd-brand-foot { border-top: 0; padding-top: 0; }
  .fd-stage { padding: 12px 24px 28px; }
}
@media (max-height: 720px) {
  .fd-stage { padding-block: 20px; }
  .fd-paper { padding: 22px 26px 20px; }
  .fd-heading { font-size: 30px; }
  .fd-tabs { margin: 14px 0 14px; }
  .fd-divider { margin: 12px 0; }
  .fd-form { gap: 11px; }
  .fd-field input, .fd-oauth-button { height: 40px; }
  .fd-submit { height: 42px; }
  .fd-eye { top: 2px; }
  .fd-brand { padding-block: 26px 22px; }
  .fd-lede { margin-top: 14px; }
  .fd-facts { margin-top: 20px; gap: 12px; }
}
@media (prefers-reduced-motion: reduce) {
  .fd-sheet-mid, .fd-sheet-back { animation: none; }
}
`;
