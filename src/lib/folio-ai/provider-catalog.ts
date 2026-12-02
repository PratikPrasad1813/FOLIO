/**
 * The AI providers Folio can use, in one place that is safe for both the browser
 * and the server (no SDKs are imported here). The model lists are only
 * suggestions: AI Settings can load the live list from the provider, and any
 * model name the provider accepts can be typed in.
 */
export type BYOKProviderId = "anthropic" | "openai" | "openrouter" | "google";

export const BYOK_PROVIDER_IDS: BYOKProviderId[] = ["anthropic", "openai", "openrouter", "google"];

export interface BYOKProviderMeta {
  id: BYOKProviderId;
  /** Short name shown on the provider buttons. */
  shortLabel: string;
  label: string;
  defaultModel: string;
  models: { id: string; label: string }[];
  keyUrl: string;
  keyLabel: string;
  keyHint: string;
}

export const BYOK_PROVIDERS: Record<BYOKProviderId, BYOKProviderMeta> = {
  anthropic: {
    id: "anthropic",
    shortLabel: "Anthropic",
    label: "Anthropic (Claude)",
    defaultModel: "claude-sonnet-5-5",
    models: [
      { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5 — balanced default" },
      { id: "claude-haiku-5-5", label: "Claude Haiku 5.5 — fastest" },
      { id: "claude-opus-5-5", label: "Claude Opus 5.5 — most capable" },
    ],
    keyUrl: "https://console.anthropic.com/settings/keys",
    keyLabel: "console.anthropic.com",
    keyHint: "Starts with sk-ant-…",
  },
  openai: {
    id: "openai",
    shortLabel: "OpenAI",
    label: "OpenAI (GPT)",
    defaultModel: "gpt-4o-mini",
    models: [
      { id: "gpt-4o-mini", label: "GPT-4o mini — efficient default" },
      { id: "gpt-4o", label: "GPT-4o — most capable" },
    ],
    keyUrl: "https://platform.openai.com/api-keys",
    keyLabel: "platform.openai.com",
    keyHint: "Starts with sk-…",
  },
  openrouter: {
    id: "openrouter",
    shortLabel: "OpenRouter",
    label: "OpenRouter (many providers)",
    defaultModel: "openai/gpt-4o-mini",
    models: [
      { id: "openai/gpt-4o-mini", label: "OpenAI GPT-4o mini" },
      { id: "openai/gpt-4o", label: "OpenAI GPT-4o" },
    ],
    keyUrl: "https://openrouter.ai/keys",
    keyLabel: "openrouter.ai/keys",
    keyHint: "Starts with sk-or-…",
  },
  google: {
    id: "google",
    shortLabel: "Google AI Studio",
    label: "Google AI Studio (Gemini)",
    defaultModel: "gemini-3.5-flash-lite",
    models: [
      { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash Lite — fast default" },
      { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash — most intelligent Flash" },
      { id: "gemini-4-argon", label: "Gemini 4 Argon — flagship reasoning" },
      { id: "gemini-3.1-pro-preview", label: "Gemini 3.1 Pro — advanced reasoning (preview)" },
    ],
    keyUrl: "https://aistudio.google.com/apikey",
    keyLabel: "aistudio.google.com",
    keyHint: "Starts with AIza…",
  },
};

export function isBYOKProviderId(value: unknown): value is BYOKProviderId {
  return typeof value === "string" && (BYOK_PROVIDER_IDS as string[]).includes(value);
}
