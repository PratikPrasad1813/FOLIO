"use client";

/**
 * Browser side of Folio AI's bring-your-own-key setup.
 *
 * The person's API key is saved on Folio's server, sealed with AES-256-GCM (see
 * @/lib/secret-vault), and is never kept in this browser or sent back to it: this
 * file only ever sees the last four characters. Requests to /api/ai/generate carry
 * no key at all; the server opens the saved one just long enough to call the provider.
 *
 * Folio before V1.8 kept the key in this browser's localStorage. `migrateLegacyBrowserKeys`
 * moves any such key into the encrypted store the first time AI Settings or the chat
 * opens, then wipes it from the browser.
 */
import type { AIProvider, ChatMessage } from "@/lib/folio-ai/provider";
import type { AIProgress } from "@/lib/folio-ai/types";
import {
  BYOK_PROVIDERS,
  BYOK_PROVIDER_IDS,
  isBYOKProviderId,
  type BYOKProviderId,
  type BYOKProviderMeta,
} from "@/lib/folio-ai/provider-catalog";

export { isBYOKProviderId };

/** What the settings screen lists: the shared catalog, with the short names for the provider buttons. */
export const BYOK_PROVIDER_OPTIONS: (BYOKProviderMeta & { label: string })[] = BYOK_PROVIDER_IDS.map(id => ({
  ...BYOK_PROVIDERS[id],
  label: BYOK_PROVIDERS[id].shortLabel,
}));

/* ------------------------------------------------------------------ */
/* Talking to Folio's key endpoints                                     */
/* ------------------------------------------------------------------ */

export interface SavedAIKey {
  provider: BYOKProviderId;
  last4: string;
  model: string;
  active: boolean;
  updatedAt: string;
}

export interface AIKeyStatus {
  vaultReady: boolean;
  vaultMessage: string | null;
  active: { provider: BYOKProviderId; model: string; last4: string } | null;
  keys: SavedAIKey[];
}

export type AIConnectionTest =
  | { ok: true; latencyMs: number; model: string; reply: string }
  | { ok: false; code: string; message: string };

export interface ModelChoice { id: string; label: string }

export class AIKeyRequestError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) {
    super(message);
    this.name = "AIKeyRequestError";
  }
}

async function keyRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      cache: "no-store",
      ...init,
      headers: { "Content-Type": "application/json", ...(init.headers ?? {}) },
    });
  } catch {
    throw new AIKeyRequestError("Folio could not be reached. Check your internet connection and try again.", 0, "offline");
  }
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    const message = typeof body.error === "string" && body.error ? body.error : "Folio could not complete that. Please try again.";
    throw new AIKeyRequestError(message, response.status, typeof body.code === "string" ? body.code : "error");
  }
  return body as T;
}

let cachedStatus: AIKeyStatus | null = null;
let migration: Promise<void> | null = null;

/** The saved-key list as of the last time it was fetched or changed (null before the first fetch). */
export function currentAIKeyStatus(): AIKeyStatus | null {
  return cachedStatus;
}

export async function fetchAIKeyStatus(): Promise<AIKeyStatus> {
  await (migration ??= migrateLegacyBrowserKeys().catch(() => {}).finally(() => { migration = null; }));
  cachedStatus = await keyRequest<AIKeyStatus>("/api/ai/keys");
  return cachedStatus;
}

export async function saveAIKey(input: { provider: BYOKProviderId; apiKey?: string; model?: string; makeActive?: boolean }): Promise<AIKeyStatus> {
  cachedStatus = await keyRequest<AIKeyStatus>("/api/ai/keys", { method: "PUT", body: JSON.stringify(input) });
  return cachedStatus;
}

export async function removeAIKey(provider: BYOKProviderId): Promise<AIKeyStatus> {
  cachedStatus = await keyRequest<AIKeyStatus>(`/api/ai/keys?provider=${encodeURIComponent(provider)}`, { method: "DELETE" });
  return cachedStatus;
}

/** Tests the pasted key, or the saved key when `apiKey` is left out. */
export function testAIKey(input: { provider: BYOKProviderId; model?: string; apiKey?: string }): Promise<AIConnectionTest> {
  return keyRequest<AIConnectionTest>("/api/ai/keys/test", { method: "POST", body: JSON.stringify(input) });
}

/** The models the provider offers for the pasted key, or for the saved key when `apiKey` is left out. */
export async function listAIModels(input: { provider: BYOKProviderId; apiKey?: string }): Promise<ModelChoice[]> {
  const body = await keyRequest<{ models: ModelChoice[] }>("/api/ai/keys/models", { method: "POST", body: JSON.stringify(input) });
  return Array.isArray(body.models) ? body.models : [];
}

/* ------------------------------------------------------------------ */
/* Moving keys out of this browser (Folio before V1.8 kept them here)   */
/* ------------------------------------------------------------------ */

const LEGACY_STORAGE = {
  provider: "folio_ai_provider",
  keyPrefix: "folio_ai_key_",
  modelPrefix: "folio_ai_model_",
} as const;

function legacyStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function forgetLegacy(storage: Storage, provider: BYOKProviderId) {
  try {
    storage.removeItem(LEGACY_STORAGE.keyPrefix + provider);
    storage.removeItem(LEGACY_STORAGE.modelPrefix + provider);
  } catch { /* storage unavailable: nothing to wipe */ }
}

/**
 * Uploads any key this browser still holds to the encrypted store and wipes it from
 * the browser. A key the server cannot take right now (offline, not signed in, no
 * encryption key on the server) stays where it is and is tried again next time.
 * A key the server rejects as invalid is dropped: it could never have worked.
 */
export async function migrateLegacyBrowserKeys(): Promise<void> {
  const storage = legacyStorage();
  if (!storage) return;
  const found: { provider: BYOKProviderId; key: string; model: string }[] = [];
  let activeProvider: string | null = null;
  try {
    activeProvider = storage.getItem(LEGACY_STORAGE.provider);
    for (const provider of BYOK_PROVIDER_IDS) {
      const key = (storage.getItem(LEGACY_STORAGE.keyPrefix + provider) ?? "").trim();
      if (key) found.push({ provider, key, model: (storage.getItem(LEGACY_STORAGE.modelPrefix + provider) ?? "").trim() });
    }
  } catch {
    return;
  }
  if (!found.length) {
    try { storage.removeItem(LEGACY_STORAGE.provider); } catch { /* ignore */ }
    return;
  }

  let status: AIKeyStatus;
  try {
    status = await keyRequest<AIKeyStatus>("/api/ai/keys");
  } catch {
    return;
  }
  if (!status.vaultReady) return;

  // The key that was in use goes last, so it ends up as the active one.
  found.sort((a, b) => Number(a.provider === activeProvider) - Number(b.provider === activeProvider));
  for (const entry of found) {
    if (status.keys.some(saved => saved.provider === entry.provider)) {
      forgetLegacy(storage, entry.provider); // the encrypted copy wins
      continue;
    }
    try {
      status = await keyRequest<AIKeyStatus>("/api/ai/keys", {
        method: "PUT",
        body: JSON.stringify({ provider: entry.provider, apiKey: entry.key, model: entry.model || undefined, makeActive: entry.provider === activeProvider }),
      });
      forgetLegacy(storage, entry.provider);
    } catch (error) {
      if (error instanceof AIKeyRequestError && error.status === 400) forgetLegacy(storage, entry.provider);
      else return; // try again next time
    }
  }
  try {
    if (BYOK_PROVIDER_IDS.every(provider => !storage.getItem(LEGACY_STORAGE.keyPrefix + provider))) storage.removeItem(LEGACY_STORAGE.provider);
  } catch { /* ignore */ }
}

/* ------------------------------------------------------------------ */
/* The provider the chat talks through                                  */
/* ------------------------------------------------------------------ */

interface NeutralChunk {
  type?: "token" | "usage" | "error" | "stage" | "replace";
  text?: string;
  promptTokens?: number;
  outputTokens?: number;
  message?: string;
}

export class MissingKeyError extends Error {
  constructor() {
    super("Please add your API key in AI Settings.");
    this.name = "MissingKeyError";
  }
}

export interface ActiveAIKey { provider: BYOKProviderId; model: string }

export class BYOKProvider implements AIProvider {
  readonly providerId: BYOKProviderId;
  readonly inferenceLocation = "hosted" as const;
  readonly modelId: string;
  readonly modelName: string;

  constructor(active: ActiveAIKey) {
    this.providerId = active.provider;
    this.modelId = active.model;
    const option = BYOK_PROVIDERS[active.provider];
    const modelLabel = option.models.find(model => model.id === active.model)?.label.split(" — ")[0] ?? active.model;
    this.modelName = `${option.shortLabel} · ${modelLabel}`;
  }

  async initialize(onProgress: (progress: AIProgress) => void): Promise<{ cached: boolean }> {
    onProgress({ progress: 0.4, text: "Connecting to your AI provider…", cached: false });
    const response = await fetch("/api/ai/generate", { cache: "no-store" });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || "Could not reach the Folio AI service.");
    if (body.configured !== true) throw new MissingKeyError();
    onProgress({ progress: 1, text: `${this.modelName} is ready.`, cached: false });
    return { cached: false };
  }

  async generate(
    messages: ChatMessage[],
    signal: AbortSignal,
    onToken: (token: string) => void,
    onStage?: (stage: string) => void,
    taskId?: string,
    onReplace?: (text: string) => void,
    resume?: boolean,
  ): Promise<{ text: string; outputTokens: number; promptTokens?: number }> {
    if (!taskId) throw new Error("Folio AI generation requires an active Folio AI task.");
    onStage?.("Connecting to your AI provider…");
    const response = await fetch("/api/ai/generate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ taskId, messages, ...(resume ? { resume: true } : {}) }),
      signal,
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      if (response.status === 400 && body.code === "api_key_required") throw new MissingKeyError();
      throw new Error(body.error || `Your AI provider request failed (${response.status}).`);
    }
    if (!response.body) throw new Error("Your AI provider returned an empty response stream.");

    onStage?.("Your assistant is thinking through the request…");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let text = "";
    let promptTokens: number | undefined;
    let outputTokens = 0;

    const consumeEvent = (event: string) => {
      const data = event
        .split(/\r?\n/)
        .filter(line => line.startsWith("data:"))
        .map(line => line.slice(5).trim())
        .join("\n");
      if (!data) return;
      let chunk: NeutralChunk;
      try {
        chunk = JSON.parse(data) as NeutralChunk;
      } catch {
        throw new Error("Folio AI received a malformed streaming response.");
      }
      if (chunk.type === "error") throw new Error(chunk.message || "Your AI provider could not complete the request.");
      if (chunk.type === "token" && chunk.text) {
        text += chunk.text;
        onToken(chunk.text);
      }
      if (chunk.type === "stage" && chunk.text) onStage?.(chunk.text);
      if (chunk.type === "replace" && typeof chunk.text === "string") {
        text = chunk.text;
        onReplace?.(chunk.text);
      }
      if (chunk.type === "usage") {
        if (typeof chunk.promptTokens === "number") promptTokens = chunk.promptTokens;
        if (typeof chunk.outputTokens === "number") outputTokens = chunk.outputTokens;
      }
    };

    try {
      while (true) {
        if (signal.aborted) throw new DOMException("Generation stopped.", "AbortError");
        const { done, value } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        const events = buffer.split(/\r?\n\r?\n/);
        buffer = events.pop() ?? "";
        for (const event of events) consumeEvent(event);
        if (done) break;
      }
      if (buffer.trim()) consumeEvent(buffer);
    } finally {
      reader.releaseLock();
    }

    if (signal.aborted) throw new DOMException("Generation stopped.", "AbortError");
    if (!text.trim()) throw new Error("Your AI provider returned no text. Try rephrasing the request.");
    return { text: text.trim(), outputTokens, promptTokens };
  }

  async interrupt() {}
  async resetConversation() {}
  async unload() {}
}
