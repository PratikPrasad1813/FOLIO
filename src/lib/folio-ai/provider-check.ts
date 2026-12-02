/**
 * "Test connection" and "Refresh list" for AI Settings (server side only).
 * Both spend a real request on the person's own key, and both answer in plain English.
 */
import Anthropic from "@anthropic-ai/sdk";
import { AIRequestError } from "@/lib/folio-ai/errors";
import { streamBYOKChat, type BYOKConfig } from "@/lib/folio-ai/byok-service";
import { explainProviderError, redactSecrets } from "@/lib/folio-ai/provider-errors";
import type { BYOKProviderId } from "@/lib/folio-ai/provider-catalog";

export type ConnectionTestResult =
  | { ok: true; latencyMs: number; model: string; reply: string }
  | { ok: false; code: string; message: string };

const TEST_TIMEOUT_MS = 30_000;

/** Sends one tiny message and reports whether the key, the model and the provider all work. */
export async function testConnection(config: BYOKConfig): Promise<ConnectionTestResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TEST_TIMEOUT_MS);
  const started = Date.now();
  let reply = "";
  try {
    await streamBYOKChat(config, {
      messages: [{ role: "user", content: "Reply with the single word: ready" }],
      signal: controller.signal,
      maxOutputTokens: 64,
      onToken: token => { reply += token; },
    });
    if (!reply.trim()) {
      return { ok: false, code: "provider_empty", message: "The key works, but this model sent back no text. Pick another model and test again." };
    }
    return { ok: true, latencyMs: Date.now() - started, model: config.model, reply: reply.trim().slice(0, 40) };
  } catch (error) {
    if (controller.signal.aborted) {
      return { ok: false, code: "provider_timeout", message: "The provider did not answer within 30 seconds. Try again, or pick a faster model." };
    }
    if (error instanceof AIRequestError) return { ok: false, code: error.code, message: error.message };
    const explained = explainProviderError(config.provider, config.model, error, [config.apiKey]);
    return { ok: false, code: explained.code, message: explained.message };
  } finally {
    clearTimeout(timer);
  }
}

export interface ModelChoice { id: string; label: string }

const LIST_TIMEOUT_MS = 15_000;
const MAX_MODELS = 300;

interface ListEndpoint { url: string; headers: Record<string, string> }

/** Anthropic's own SDK asks the question, so the key is presented exactly the way the SDK (and the chat) presents it. */
async function listAnthropicModels(apiKey: string, signal: AbortSignal): Promise<unknown> {
  const client = new Anthropic({ apiKey, maxRetries: 0 });
  const page = await client.models.list({ limit: 100 }, { signal });
  return { data: page.data };
}

function listEndpoint(provider: Exclude<BYOKProviderId, "anthropic">, apiKey: string): ListEndpoint {
  switch (provider) {
    case "openai":
      return { url: "https://api.openai.com/v1/models", headers: { Authorization: `Bearer ${apiKey}` } };
    case "openrouter":
      return { url: "https://openrouter.ai/api/v1/models", headers: { Authorization: `Bearer ${apiKey}`, "X-Title": "Folio Workspace Studio" } };
    case "google":
      return { url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", headers: { "x-goog-api-key": apiKey } };
  }
}

const NOT_FOR_CHAT = /(?:embed|moderation|whisper|tts|dall-e|image|audio|realtime|transcribe|search|computer-use|davinci|babbage|instruct)/i;

function toChoices(provider: BYOKProviderId, body: unknown): ModelChoice[] {
  const record = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const choices: ModelChoice[] = [];
  if (provider === "google") {
    const models = Array.isArray(record.models) ? record.models : [];
    for (const entry of models) {
      const item = entry as { name?: unknown; displayName?: unknown; supportedGenerationMethods?: unknown };
      const id = typeof item.name === "string" ? item.name.replace(/^models\//, "") : "";
      const methods = Array.isArray(item.supportedGenerationMethods) ? item.supportedGenerationMethods : [];
      if (!id.startsWith("gemini") || !methods.includes("generateContent") || NOT_FOR_CHAT.test(id)) continue;
      choices.push({ id, label: typeof item.displayName === "string" && item.displayName ? item.displayName : id });
    }
  } else {
    const data = Array.isArray(record.data) ? record.data : [];
    for (const entry of data) {
      const item = entry as { id?: unknown; display_name?: unknown; name?: unknown };
      const id = typeof item.id === "string" ? item.id : "";
      if (!id) continue;
      if (provider === "openai" && (!/^(?:gpt-|o\d|chatgpt-)/i.test(id) || NOT_FOR_CHAT.test(id))) continue;
      const label = provider === "anthropic" ? item.display_name : provider === "openrouter" ? item.name : null;
      choices.push({ id, label: typeof label === "string" && label ? label : id });
    }
  }
  const seen = new Set<string>();
  return choices
    .filter(choice => /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/.test(choice.id) && !seen.has(choice.id) && !!seen.add(choice.id))
    .sort((a, b) => a.id.localeCompare(b.id))
    .slice(0, MAX_MODELS);
}

/** Asks the provider which models this key can use. */
export async function listProviderModels(provider: BYOKProviderId, apiKey: string): Promise<ModelChoice[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LIST_TIMEOUT_MS);
  try {
    if (provider === "anthropic") return toChoices(provider, await listAnthropicModels(apiKey, controller.signal));
    const endpoint = listEndpoint(provider, apiKey);
    const response = await fetch(endpoint.url, { headers: endpoint.headers, signal: controller.signal, cache: "no-store" });
    const text = await response.text();
    let body: unknown = null;
    try { body = JSON.parse(text); } catch { /* not JSON: handled below */ }
    if (!response.ok) {
      const sentence = (body as { error?: { message?: unknown } } | null)?.error?.message;
      const explained = explainProviderError(provider, "", { status: response.status, message: typeof sentence === "string" ? sentence : redactSecrets(text.slice(0, 200), [apiKey]) }, [apiKey]);
      throw new AIRequestError(explained.message, explained.status, explained.code);
    }
    return toChoices(provider, body);
  } catch (error) {
    if (error instanceof AIRequestError) throw error;
    if (controller.signal.aborted) throw new AIRequestError("The provider did not send its list of models in time. Try again.", 504, "provider_timeout");
    const explained = explainProviderError(provider, "", error, [apiKey]);
    throw new AIRequestError(explained.message, explained.status, explained.code);
  } finally {
    clearTimeout(timer);
  }
}
