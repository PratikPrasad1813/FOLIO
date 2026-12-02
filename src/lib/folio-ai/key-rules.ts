/**
 * Rules for the API keys people paste into AI Settings. Pure functions with no
 * server or browser dependencies, so the settings screen and the server check
 * a key in exactly the same way (and the checks can be unit-tested).
 */
import type { BYOKProviderId } from "@/lib/folio-ai/provider-catalog";

export const PROVIDER_NAMES: Record<BYOKProviderId, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  openrouter: "OpenRouter",
  google: "Google AI Studio",
};

/** "a Google AI Studio key", "an OpenAI key". */
export function withArticle(name: string): string {
  return `${/^[AEIOU]/i.test(name) ? "an" : "a"} ${name}`;
}

export const MIN_API_KEY_LENGTH = 8;
export const MAX_API_KEY_LENGTH = 512;

/** Removes the spaces, line breaks and quotes people often copy along with a key. */
export function cleanApiKey(raw: string): string {
  return raw.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
}

/**
 * Only keys that clearly belong to another provider are recognised. A key in a
 * format we do not know is never rejected here: the provider is the judge of that.
 */
export function detectKeyProvider(key: string): BYOKProviderId | null {
  if (/^sk-ant-/i.test(key)) return "anthropic";
  if (/^sk-or-/i.test(key)) return "openrouter";
  if (/^AIza/.test(key)) return "google";
  return null;
}

/** A plain-English problem with the key, or null when it looks fine. */
export function apiKeyProblem(provider: BYOKProviderId, rawKey: string): string | null {
  const key = cleanApiKey(rawKey);
  if (key.length < MIN_API_KEY_LENGTH) return "Enter the API key for your chosen provider.";
  if (key.length > MAX_API_KEY_LENGTH) return "That key is too long to be an API key. Copy just the key from your provider.";
  if (/\s/.test(key)) return "The key has a space or line break in the middle. Copy it again and paste it in one piece.";
  if (!/^[\x21-\x7e]+$/.test(key)) return "The key contains a character that is not allowed. Copy it again straight from your provider.";
  const detected = detectKeyProvider(key);
  if (detected && detected !== provider) {
    return `This looks like ${withArticle(PROVIDER_NAMES[detected])} key, but ${PROVIDER_NAMES[provider]} is selected. Choose ${PROVIDER_NAMES[detected]} above, or paste ${withArticle(PROVIDER_NAMES[provider])} key.`;
  }
  return null;
}

/** What is shown in place of a saved key. Only the last four characters survive. */
export function maskedKey(last4: string): string {
  return `••••••••${last4}`;
}

/** Model names are pasted by hand too; keep them to the characters real model ids use. */
export function cleanModelId(raw: unknown, fallback: string): string {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value || value.length > 200 || !/^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/.test(value)) return fallback;
  return value;
}
