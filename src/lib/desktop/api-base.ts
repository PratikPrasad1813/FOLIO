/**
 * Remote API origin resolution for the Folio desktop shell.
 *
 * The desktop webview loads the BUNDLED static frontend (`out/index.html`
 * served over the Tauri custom protocol), so it has no same-origin Next.js
 * server to call. Every network operation the desktop performs — sign-in,
 * the background sync engine, best-effort profile pushes — must therefore
 * target the DEPLOYED Folio API with an absolute URL.
 *
 * Resolution order (first match wins):
 *   1. `localStorage["folio.desktop.apiBase"]` — per-device override, e.g. for
 *      self-hosted or staging deployments (also usable from devtools).
 *   2. `NEXT_PUBLIC_FOLIO_API_URL` — baked in at desktop-bundle build time.
 *   3. The production deployment.
 *
 * An address Folio no longer runs on (see RETIRED_API_HOSTS) is skipped at
 * every step, so a desktop app that saved or was built with the old Render
 * address moves to the current deployment instead of failing to sign in.
 *
 * On the web runtime this module returns "" so every existing relative
 * `fetch("/api/...")` call keeps behaving exactly as before.
 */

import { isDesktopRuntime } from "@/lib/desktop/runtime";

export const DEFAULT_DESKTOP_API_BASE = "https://folio-management-studio.vercel.app";

/**
 * Hosts Folio used to run on. Google and GitHub sign-in only accept the
 * addresses registered for the current deployment, so sending the desktop app
 * to one of these ends in "Error 400: redirect_uri_mismatch".
 */
const RETIRED_API_HOSTS: ReadonlySet<string> = new Set(["folio-management-studio.onrender.com"]);

const API_BASE_STORAGE_KEY = "folio.desktop.apiBase";

/** Origin strings the desktop shell may be switched to, with scheme normalised. */
export function normaliseApiBase(value: string): string | null {
  const trimmed = value.trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** True when the address is one Folio no longer runs on. */
export function isRetiredApiBase(value: string): boolean {
  const origin = normaliseApiBase(value);
  if (!origin) return false;
  try {
    return RETIRED_API_HOSTS.has(new URL(origin).host);
  } catch {
    return false;
  }
}

/** A usable origin, or "" when the value is empty, malformed or retired. */
function usableApiBase(value: string | null | undefined): string {
  const origin = normaliseApiBase(value ?? "");
  if (!origin || isRetiredApiBase(origin)) return "";
  return origin;
}

export interface ApiBaseInputs {
  /** The per-device override saved on this computer. */
  stored?: string | null;
  /** NEXT_PUBLIC_FOLIO_API_URL, baked in when the desktop bundle was built. */
  built?: string | null;
  /** The page origin when running on localhost (development). */
  localOrigin?: string | null;
}

/** The pure part of desktopApiBase(): picks the first usable address. */
export function resolveApiBase({ stored, built, localOrigin }: ApiBaseInputs): string {
  return usableApiBase(stored) || usableApiBase(built) || usableApiBase(localOrigin) || DEFAULT_DESKTOP_API_BASE;
}

let cachedBase: string | null = null;

/**
 * The absolute origin of the deployed Folio API for this desktop shell.
 * Returns "" outside the desktop runtime (the web app is same-origin).
 */
export function desktopApiBase(): string {
  if (!isDesktopRuntime()) return "";
  if (cachedBase !== null) return cachedBase;

  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(API_BASE_STORAGE_KEY);
  } catch {
    // localStorage can be unavailable (privacy mode); fall through.
  }
  const onLocalhost = window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
  cachedBase = resolveApiBase({
    stored,
    built: typeof process.env.NEXT_PUBLIC_FOLIO_API_URL === "string" ? process.env.NEXT_PUBLIC_FOLIO_API_URL : null,
    localOrigin: onLocalhost ? window.location.origin : null,
  });
  return cachedBase;
}

/** Permanently override the API origin (Settings → advanced, or devtools). */
export function setDesktopApiBase(value: string): boolean {
  const normalised = normaliseApiBase(value);
  try {
    // A retired address is not saved: the app falls back to the current deployment.
    if (normalised && !isRetiredApiBase(normalised)) window.localStorage.setItem(API_BASE_STORAGE_KEY, normalised);
    else window.localStorage.removeItem(API_BASE_STORAGE_KEY);
  } catch {
    return false;
  }
  cachedBase = null;
  return true;
}

/**
 * Build an absolute URL for a desktop network call.
 *   desktopApiUrl("/api/sync/pull") → "https://host/api/sync/pull"  (desktop)
 *   desktopApiUrl("/api/sync/pull") → "/api/sync/pull"               (web)
 */
export function desktopApiUrl(path: string): string {
  const base = desktopApiBase();
  if (!base) return path;
  return `${base}${path.startsWith("/") ? path : `/${path}`}`;
}
