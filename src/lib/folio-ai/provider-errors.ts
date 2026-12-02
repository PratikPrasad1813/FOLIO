/**
 * Turns whatever an AI provider (or the network in between) throws into one calm,
 * plain-English sentence that says what is wrong and what to do about it.
 *
 * No SDK imports: errors are read by their shape, so this works the same for all
 * four providers. Nothing here ever returns a secret: keys are scrubbed from every
 * piece of text that is passed through.
 */
import type { BYOKProviderId } from "@/lib/folio-ai/provider-catalog";
import { PROVIDER_NAMES, withArticle } from "@/lib/folio-ai/key-rules";

export interface ExplainedProviderError {
  /** Stable machine id, for example `provider_auth_error`. */
  code: string;
  /** What the person reads. */
  message: string;
  /** The HTTP status Folio answers with (502 for a provider problem, 504 for a timeout). */
  status: number;
  /** What the provider itself said, shortened and with keys removed. Safe to log. */
  detail: string;
  /** True when asking again without the reasoning option might succeed. */
  retryableWithoutReasoning: boolean;
}

/** Replaces anything that looks like an API key (and any key we were given) with "…". */
export function redactSecrets(text: string, secrets: string[] = []): string {
  let clean = text;
  for (const secret of secrets) {
    if (secret.length >= 6) clean = clean.split(secret).join("…");
  }
  return clean
    .replace(/sk-(?:ant|or|proj|svcacct)?-?[A-Za-z0-9_-]{16,}/g, "…")
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, "…")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, "Bearer …");
}

function numberOf(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** Digs the provider's own sentence out of the several shapes SDK errors come in. */
function providerSentence(error: unknown): string {
  if (!error || typeof error !== "object") return typeof error === "string" ? error : "";
  const record = error as Record<string, unknown>;
  const nested = record.error && typeof record.error === "object" ? (record.error as Record<string, unknown>) : null;
  const candidates: unknown[] = [nested?.message, record.message];
  for (const candidate of candidates) {
    if (typeof candidate !== "string" || !candidate.trim()) continue;
    // Google sometimes wraps its JSON error in the message text.
    const quoted = /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(candidate);
    const text = quoted ? quoted[1].replace(/\\n/g, " ").replace(/\\"/g, '"') : candidate;
    return text.replace(/^\d{3}\s+/, "").replace(/\s+/g, " ").trim();
  }
  return "";
}

function codeOf(error: unknown): string {
  if (!error || typeof error !== "object") return "";
  const record = error as { code?: unknown; cause?: { code?: unknown } };
  const code = record.code ?? record.cause?.code;
  return typeof code === "string" ? code : "";
}

const REGION = /location is not supported|not available in your (?:country|region)|region.{0,30}not supported/i;
const AUTH = /api[ _-]?key (?:not valid|is invalid|invalid)|invalid[ _-]?api[ _-]?key|incorrect api key|invalid x-api-key|invalid_api_key|authentication|unauthorized|permission[_ ]denied|credentials/i;
const BILLING = /insufficient (?:credit|fund|balance|quota)|credit balance is too low|requires more credits|billing|payment required|add credits/i;
const MODEL_MISSING = /(?:model|models\/)[^.]{0,80}(?:not found|does not exist|is not supported|not available|unknown)|not_found_error|no such model|invalid model/i;
const QUOTA = /quota|resource[_ ]exhausted|exceeded your current|rate[_ ]limit|too many requests/i;
const TOO_LONG = /context (?:length|window)|maximum context|too long|too many tokens|prompt is too long|reduce the length/i;

export function explainProviderError(
  provider: BYOKProviderId,
  model: string,
  error: unknown,
  secrets: string[] = [],
): ExplainedProviderError {
  const name = PROVIDER_NAMES[provider];
  const status = numberOf((error as { status?: unknown })?.status);
  const networkCode = codeOf(error);
  const sentence = providerSentence(error);
  const detail = redactSecrets(sentence, secrets).slice(0, 160);
  const said = detail ? ` ${name} said: “${detail}”` : "";
  const make = (code: string, message: string, httpStatus = 502, retryableWithoutReasoning = false): ExplainedProviderError => ({
    code,
    message: `${message}${said}`.slice(0, 480),
    status: httpStatus,
    detail,
    retryableWithoutReasoning,
  });
  const text = `${sentence} ${(error as { name?: string })?.name ?? ""}`;

  if (
    (error as { name?: string })?.name === "APIConnectionTimeoutError" ||
    ["ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"].includes(networkCode) ||
    status === 408 || status === 504
  ) {
    return make("provider_timeout", `${name} took too long to answer. Try again, or pick a faster model in AI Settings.`, 504);
  }
  if (
    ["ECONNRESET", "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EPIPE", "UND_ERR_SOCKET"].includes(networkCode) ||
    (error as { name?: string })?.name === "APIConnectionError" ||
    (!status && /connection error|fetch failed|network|socket hang up/i.test(sentence))
  ) {
    return make("provider_unreachable", `Folio’s server could not reach ${name} just now. Try again in a moment.`);
  }
  if (REGION.test(text)) {
    return make("provider_region", `${name} does not allow this key to be used from the region Folio’s server is in. Try OpenRouter, or another provider, in AI Settings.`);
  }
  if (status === 401 || AUTH.test(text)) {
    return make("provider_auth_error", `${name} did not accept this API key. Check that you copied the whole key, and that it is ${withArticle(name)} key.`);
  }
  if (status === 402 || BILLING.test(text)) {
    return make("provider_billing", `Your ${name} account has no credit left, or billing is not set up. Fix that with ${name}, then try again.`);
  }
  if (status === 404 || MODEL_MISSING.test(text)) {
    return make(
      "provider_model_missing",
      model
        ? `${name} does not have a model called “${model}” for this key. Open AI Settings, press “Refresh list” and pick one from the list.`
        : `${name} could not find what was asked for. Check the key and try again.`,
    );
  }
  if (status === 429 || QUOTA.test(text)) {
    const quota = /quota|resource[_ ]exhausted|exceeded your current/i.test(text);
    return make(
      quota ? "provider_quota" : "provider_rate_limited",
      quota
        ? `This ${name} key has used up its free or paid allowance for now. Wait a while, or check the plan on your ${name} account.`
        : `${name} is limiting how fast this key can be used. Wait a minute and try again.`,
    );
  }
  if (status === 403) {
    return make("provider_auth_error", `${name} refused this key for this model. Check the key’s permissions on your ${name} account.`);
  }
  if (status === 413 || (status === 400 && TOO_LONG.test(text))) {
    return make("provider_too_long", "This chat is too long for the model. Start a new chat or shorten your message.", 413);
  }
  if (status === 400) {
    return make("provider_bad_request", `${name} did not accept this request.`, 502, true);
  }
  if (status >= 500 || /overloaded|unavailable|try again later/i.test(text)) {
    return make("provider_unavailable", `${name} is having trouble right now. Try again in a moment.`);
  }
  return make("provider_error", `${name} could not complete this request. Try again, or pick another model in AI Settings.`);
}
