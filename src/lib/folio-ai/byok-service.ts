/**
 * Folio AI BYOK engine (server-side only).
 *
 * Folio ships no central AI provider key. Every inference request carries the
 * user's own credentials through request headers, and this module is the single
 * place where third-party AI SDKs are constructed or called:
 *
 *   anthropic   -> @anthropic-ai/sdk   (Claude)
 *   openai      -> openai              (GPT)
 *   openrouter  -> openai              (same SDK, OpenRouter base URL)
 *   google      -> openai              (same SDK, Google AI Studio's official
 *                                      OpenAI-compatible endpoint)
 *
 * Nothing here may read provider credentials from the environment. The person's
 * key arrives already opened (see @/lib/folio-ai/key-store) or, for apps older
 * than V1.8, in request headers; a request without a key fails fast with
 * `api_key_required`.
 */
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { AIRequestError } from "@/lib/folio-ai/errors";
import { FOLIO_AI_CONFIG } from "@/lib/folio-ai/config";
import { explainProviderError } from "@/lib/folio-ai/provider-errors";

import {
  BYOK_PROVIDER_IDS,
  BYOK_PROVIDERS,
  isBYOKProviderId,
  type BYOKProviderId,
  type BYOKProviderMeta,
} from "@/lib/folio-ai/provider-catalog";

export { BYOK_PROVIDER_IDS, BYOK_PROVIDERS, isBYOKProviderId };
export type { BYOKProviderId, BYOKProviderMeta };

export interface BYOKConfig {
  provider: BYOKProviderId;
  apiKey: string;
  model: string;
}

const HEADER_KEY = "x-user-ai-key";
const HEADER_PROVIDER = "x-user-ai-provider";
const HEADER_MODEL = "x-user-ai-model";

/**
 * Extracts and validates the BYOK credentials attached to an AI request.
 * Throws a 400 `api_key_required` error when no usable key is present.
 */
export function requireBYOKConfig(request: Request): BYOKConfig {
  const apiKey = (request.headers.get(HEADER_KEY) ?? "").trim();
  const providerRaw = (request.headers.get(HEADER_PROVIDER) ?? "").trim();
  const modelRaw = (request.headers.get(HEADER_MODEL) ?? "").trim();

  if (!apiKey) {
    throw new AIRequestError("Please provide an API key in AI Settings.", 400, "api_key_required");
  }
  if (apiKey.length < 8 || apiKey.length > 512) {
    throw new AIRequestError("Please provide an API key in AI Settings.", 400, "api_key_required");
  }
  if (!isBYOKProviderId(providerRaw)) {
    throw new AIRequestError("Please provide an API key in AI Settings.", 400, "api_key_required");
  }
  const meta = BYOK_PROVIDERS[providerRaw];
  const model = modelRaw && modelRaw.length <= 200 ? modelRaw : meta.defaultModel;
  return { provider: providerRaw, apiKey, model };
}

/** OpenAI-compatible base URLs: providers reachable through the `openai` SDK. */
const OPENAI_COMPATIBLE_BASE_URLS: Partial<Record<BYOKProviderId, string>> = {
  openrouter: "https://openrouter.ai/api/v1",
  // Google AI Studio's official OpenAI-compatible endpoint (streaming and
  // stream_options.include_usage are supported; unknown parameters are ignored).
  google: "https://generativelanguage.googleapis.com/v1beta/openai/",
};

/** Builds the provider SDK client for a BYOK config. Never cached — keys are per-request. */
export function createBYOKClient(config: BYOKConfig): { kind: "anthropic"; client: Anthropic } | { kind: "openai"; client: OpenAI } {
  if (config.provider === "anthropic") {
    return {
      kind: "anthropic",
      client: new Anthropic({ apiKey: config.apiKey, maxRetries: 0 }),
    };
  }
  const baseURL = OPENAI_COMPATIBLE_BASE_URLS[config.provider];
  return {
    kind: "openai",
    client: new OpenAI({
      apiKey: config.apiKey,
      ...(baseURL ? { baseURL } : {}),
      maxRetries: 0,
      ...(config.provider === "openrouter" ? { defaultHeaders: { "X-Title": "Folio Workspace Studio" } } : {}),
    }),
  };
}

/**
 * Translates provider SDK failures (rejected keys, rate limits, missing models, a
 * provider outage, a dropped connection) into AIRequestErrors, so every provider
 * shows the same calm, specific message. Cancelling a request (AbortError) passes
 * through untouched.
 */
function wrapProviderError(config: BYOKConfig, error: unknown): unknown {
  if (error instanceof AIRequestError) return error;
  if ((error as { name?: string })?.name === "AbortError" || (error as { name?: string })?.name === "APIUserAbortError") return error;
  const explained = explainProviderError(config.provider, config.model, error, [config.apiKey]);
  // One line for whoever runs the server: what failed, never the key.
  console.error(`[folio-ai] ${config.provider} request failed`, { model: config.model, status: (error as { status?: unknown })?.status, code: explained.code, detail: explained.detail });
  return new AIRequestError(explained.message, explained.status, explained.code);
}

/** OpenAI models that think before they answer (the GPT-5 family and the o-series). */
function isOpenAIReasoningModel(model: string): boolean {
  return /^(?:gpt-5|o\d)/i.test(model.trim());
}

type ChatLimits =
  | { max_tokens: number; reasoning_effort?: "low" }
  | { max_completion_tokens: number; reasoning_effort?: "low" };

/**
 * Length and "thinking" settings for the OpenAI-style providers.
 *
 * Models that think before they answer (Google's Gemini 3 and 4, OpenAI's GPT-5 and
 * o-series) count that thinking toward the length limit. With a small limit and the
 * default thinking level, such a model can use up everything it is allowed and write
 * no reply at all, so these get more room and a lighter thinking level
 * (`reasoning_effort`). Everyone else keeps the normal limit.
 */
export function openAIChatLimits(
  provider: BYOKProviderId,
  model: string,
  maxOutputTokens: number,
  withReasoning = true,
): ChatLimits {
  const effort = withReasoning ? { reasoning_effort: "low" as const } : {};
  if (provider === "google") return { max_tokens: Math.max(4096, maxOutputTokens * 4), ...effort };
  if (provider === "openrouter") return { max_tokens: Math.max(2048, maxOutputTokens * 2) };
  if (isOpenAIReasoningModel(model)) return { max_completion_tokens: Math.max(4096, maxOutputTokens * 4), ...effort };
  return { max_completion_tokens: Math.max(256, maxOutputTokens) };
}

/** True when the thinking option is part of the request, so asking again without it makes sense. */
function sendsReasoning(provider: BYOKProviderId, model: string): boolean {
  return provider === "google" || (provider === "openai" && isOpenAIReasoningModel(model));
}

/** The provider refused the request itself and a plainer request might be accepted (for example an option the model does not know). */
function mayRetryWithoutReasoning(config: BYOKConfig, error: unknown): boolean {
  if (!sendsReasoning(config.provider, config.model)) return false;
  if (error instanceof AIRequestError) return false;
  return explainProviderError(config.provider, config.model, error, [config.apiKey]).retryableWithoutReasoning;
}

export interface StreamChatOptions {
  messages: { role: "system" | "user" | "assistant"; content: string }[];
  signal: AbortSignal;
  maxOutputTokens: number;
  onToken: (text: string) => void;
  onUsage?: (usage: { promptTokens?: number; outputTokens?: number }) => void;
}

/**
 * Streams a chat completion from the configured provider, forwarding tokens as
 * they arrive. System messages are folded into the provider-native system slot
 * (Anthropic top-level `system`, OpenAI `system` role).
 */
export async function streamBYOKChat(config: BYOKConfig, options: StreamChatOptions): Promise<void> {
  // Folio asks for room to write a whole plan. A model that allows less says so before it
  // writes anything, so ask again with a smaller limit instead of failing the person's request.
  const ladder = [...new Set([options.maxOutputTokens, 4096, 2048].filter(value => value <= options.maxOutputTokens))];
  let wroteSomething = false;
  const watched: StreamChatOptions = { ...options, onToken: token => { wroteSomething = true; options.onToken(token); } };
  for (let attempt = 0; attempt < ladder.length; attempt++) {
    try {
      await streamOnce(config, watched, ladder[attempt]);
      return;
    } catch (error) {
      const tooBig = error instanceof TokenLimitRefused;
      if (tooBig && !wroteSomething && attempt < ladder.length - 1) {
        console.warn(`[folio-ai] ${config.provider} model ${config.model} allows fewer than ${ladder[attempt]} output tokens; retrying with ${ladder[attempt + 1]}`);
        continue;
      }
      throw tooBig ? wrapProviderError(config, error.original) : error;
    }
  }
}

/** The provider said the requested reply length is more than this model allows. */
class TokenLimitRefused extends Error {
  constructor(readonly original: unknown) { super("token limit refused"); }
}
function refusesTokenLimit(error: unknown): boolean {
  const status = (error as { status?: unknown })?.status;
  if (status !== 400 && status !== 422) return false;
  const message = String((error as { message?: unknown })?.message ?? "");
  return /max(?:imum)?[_ ]?(?:completion[_ ]|output[_ ])?tokens|(?:completion|output) tokens|token limit/i.test(message);
}

async function streamOnce(config: BYOKConfig, options: StreamChatOptions, maxOutputTokens: number): Promise<void> {
  const client = createBYOKClient(config);
  const systemText = options.messages.filter(m => m.role === "system").map(m => m.content).join("\n\n");
  const chatMessages = options.messages
    .filter(m => m.role !== "system")
    .map(m => ({ role: m.role as "user" | "assistant", content: m.content }));

  if (client.kind === "anthropic") {
    let stream;
    try {
      stream = await client.client.messages.create(
        {
          model: config.model,
          max_tokens: Math.max(256, maxOutputTokens),
          ...(systemText ? { system: systemText } : {}),
          messages: chatMessages,
          stream: true,
        },
        { signal: options.signal },
      );
    } catch (error) {
      if (refusesTokenLimit(error)) throw new TokenLimitRefused(error);
      throw wrapProviderError(config, error);
    }
    try {
      for await (const event of stream) {
        if (event.type === "content_block_delta" && event.delta.type === "text_delta" && event.delta.text) {
          options.onToken(event.delta.text);
        } else if (event.type === "message_start" && event.message.usage?.input_tokens !== undefined) {
          options.onUsage?.({ promptTokens: event.message.usage.input_tokens });
        } else if (event.type === "message_delta" && event.usage?.output_tokens !== undefined) {
          options.onUsage?.({ outputTokens: event.usage.output_tokens });
        }
      }
    } catch (error) {
      // A problem in the middle of the answer (provider overloaded, connection dropped) reads like any other.
      throw wrapProviderError(config, error);
    }
    return;
  }

  const openStream = (withReasoning: boolean) =>
    client.client.chat.completions.create(
      {
        model: config.model,
        ...openAIChatLimits(config.provider, config.model, maxOutputTokens, withReasoning),
        messages: systemText
          ? [{ role: "system" as const, content: systemText }, ...chatMessages]
          : chatMessages,
        stream: true,
        stream_options: { include_usage: true },
      },
      { signal: options.signal },
    );
  let stream;
  try {
    try {
      stream = await openStream(true);
    } catch (error) {
      // If this model does not accept the thinking option, ask again without it.
      if (!mayRetryWithoutReasoning(config, error)) throw error;
      stream = await openStream(false);
    }
  } catch (error) {
    if (refusesTokenLimit(error)) throw new TokenLimitRefused(error);
    throw wrapProviderError(config, error);
  }
  try {
    for await (const chunk of stream) {
      const token = chunk.choices?.[0]?.delta?.content;
      if (token) options.onToken(token);
      if (chunk.usage) {
        options.onUsage?.({
          promptTokens: chunk.usage.prompt_tokens ?? undefined,
          outputTokens: chunk.usage.completion_tokens ?? undefined,
        });
      }
    }
  } catch (error) {
    throw wrapProviderError(config, error);
  }
}

/* ------------------------------------------------------------------ */
/* Structured workspace planning: executeWorkspaceAI                    */
/* ------------------------------------------------------------------ */

export type WorkspaceAIIntent = "create_task" | "create_project" | "decompose_goal" | "plan_schedule";

export interface WorkspaceAITask {
  title: string;
  description: string;
  priority: "Urgent" | "High" | "Medium" | "Low" | "None";
  estimatedMinutes: number;
  subtasks: string[];
}

export interface WorkspaceAIPlan {
  intent: WorkspaceAIIntent;
  project: { name: string; description: string; color: string } | null;
  tasks: WorkspaceAITask[];
  summary: string;
}

export const WORKSPACE_AI_INTENTS: WorkspaceAIIntent[] = ["create_task", "create_project", "decompose_goal", "plan_schedule"];

const FOLIO_COLORS = ["violet", "green", "peach", "blue", "yellow", "pink"];
const TASK_PRIORITIES = ["Urgent", "High", "Medium", "Low", "None"];

const WORKSPACE_AI_SYSTEM_PROMPT = `You are the Folio workspace planning engine. The user gives you one natural-language request about their personal workspace, and you reply with ONLY a JSON object — no prose, no markdown fences, no explanation — matching exactly this shape:

{"intent":"create_task|create_project|decompose_goal|plan_schedule","project":{"name":"...","description":"...","color":"violet|green|peach|blue|yellow|pink"},"tasks":[{"title":"...","description":"...","priority":"Urgent|High|Medium|Low|None","estimatedMinutes":30,"subtasks":["..."]}],"summary":"one or two sentences describing the plan"}

Rules:
- intent: "create_task" for one concrete task, "create_project" when the user starts a new initiative, "decompose_goal" when a broad goal must be broken into steps, "plan_schedule" when the user asks to organize or schedule existing/next work.
- Include "project" only for "create_project" (and for "decompose_goal" when a container project clearly helps). color MUST be one of violet, green, peach, blue, yellow, pink.
- "tasks" holds 1 task for "create_task", and up to 8 concrete, ordered, actionable steps otherwise. Titles are short imperative phrases. "estimatedMinutes" is a realistic integer between 5 and 480. "subtasks" holds up to 4 short strings and may be empty.
- "priority" MUST be one of Urgent, High, Medium, Low, None.
- "summary" is one or two plain sentences, no markdown.
- Output raw JSON only. Never wrap it in \`\`\` fences. Never add keys beyond the documented shape.`;

/**
 * Robustly cleans model output before JSON parsing: strips ```json / ``` code
 * fences, JS-style comments, trailing commas, and stray whitespace.
 */
export function sanitizeJsonPayload(raw: string): string {
  let text = raw.trim();
  text = text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "").trim();
  text = text.replace(/```(?:json)?\s*([\s\S]*?)\s*```/gi, "$1").trim();
  // Extract the outermost JSON object when the model adds prose around it.
  const firstBrace = text.indexOf("{");
  const lastBrace = text.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) text = text.slice(firstBrace, lastBrace + 1);
  text = text.replace(/\/\*[\s\S]*?\*\//g, "");
  text = text.replace(/\/\/[^\n]*/g, "");
  text = text.replace(/,\s*([}\]])/g, "$1");
  return text.trim();
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

function coercePlan(parsed: unknown): WorkspaceAIPlan {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new AIRequestError("The AI response could not be parsed as a workspace plan.", 502, "invalid_model_json");
  }
  const record = parsed as Record<string, unknown>;
  const intent = WORKSPACE_AI_INTENTS.includes(record.intent as WorkspaceAIIntent)
    ? (record.intent as WorkspaceAIIntent)
    : record.project ? "create_project" : "create_task";

  let project: WorkspaceAIPlan["project"] = null;
  if (record.project && typeof record.project === "object" && !Array.isArray(record.project)) {
    const rawProject = record.project as Record<string, unknown>;
    const name = String(rawProject.name ?? "").trim().slice(0, 120);
    if (name) {
      project = {
        name,
        description: String(rawProject.description ?? "").trim().slice(0, 600),
        color: FOLIO_COLORS.includes(String(rawProject.color)) ? String(rawProject.color) : "violet",
      };
    }
  }

  const rawTasks = Array.isArray(record.tasks) ? record.tasks : [];
  const tasks: WorkspaceAITask[] = [];
  for (const entry of rawTasks.slice(0, 12)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const rawTask = entry as Record<string, unknown>;
    const title = String(rawTask.title ?? "").trim().slice(0, 200);
    if (!title) continue;
    const priority = TASK_PRIORITIES.includes(String(rawTask.priority)) ? String(rawTask.priority) as WorkspaceAITask["priority"] : "Medium";
    const subtasks = Array.isArray(rawTask.subtasks)
      ? rawTask.subtasks.map(item => String(item ?? "").trim().slice(0, 200)).filter(Boolean).slice(0, 6)
      : [];
    tasks.push({
      title,
      description: String(rawTask.description ?? "").trim().slice(0, 600),
      priority,
      estimatedMinutes: clampInt(rawTask.estimatedMinutes, 5, 480, 30),
      subtasks,
    });
  }
  if (!tasks.length) {
    throw new AIRequestError("The AI response did not include any usable tasks.", 502, "invalid_model_json");
  }

  const summary = String(record.summary ?? "").trim().slice(0, 600) || `Prepared ${tasks.length} task${tasks.length === 1 ? "" : "s"} for your workspace.`;
  return { intent, project, tasks, summary };
}

/**
 * One-shot structured planner: asks the configured BYOK provider to turn a
 * natural-language prompt into a validated workspace plan JSON document.
 */
export async function executeWorkspaceAI(prompt: string, config: BYOKConfig): Promise<WorkspaceAIPlan> {
  const client = createBYOKClient(config);
  const maxOutputTokens = FOLIO_AI_CONFIG.maxOutputTokens;
  let raw = "";

  if (client.kind === "anthropic") {
    let response;
    try {
      response = await client.client.messages.create(
        {
          model: config.model,
          max_tokens: maxOutputTokens,
          system: WORKSPACE_AI_SYSTEM_PROMPT,
          messages: [{ role: "user", content: prompt }],
        },
        { maxRetries: 0 },
      );
    } catch (error) {
      throw wrapProviderError(config, error);
    }
    raw = response.content
      .map(block => (block.type === "text" ? block.text : ""))
      .join("")
      .trim();
  } else {
    let response;
    const planRequest = (withReasoning: boolean) =>
      client.client.chat.completions.create(
        {
          model: config.model,
          ...openAIChatLimits(config.provider, config.model, maxOutputTokens, withReasoning),
          messages: [
            { role: "system" as const, content: WORKSPACE_AI_SYSTEM_PROMPT },
            { role: "user" as const, content: prompt },
          ],
        },
        config.provider === "openrouter"
          ? { headers: { "X-Title": "Folio Workspace Studio" } }
          : {},
      );
    try {
      try {
        response = await planRequest(true);
      } catch (error) {
        if (!mayRetryWithoutReasoning(config, error)) throw error;
        response = await planRequest(false);
      }
    } catch (error) {
      throw wrapProviderError(config, error);
    }
    raw = (response.choices?.[0]?.message?.content ?? "").trim();
  }

  if (!raw) {
    throw new AIRequestError("The AI returned an empty response. Try rephrasing the request.", 502, "empty_model_response");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(sanitizeJsonPayload(raw));
  } catch {
    throw new AIRequestError("The AI response was not valid JSON. Try again or pick another model.", 502, "invalid_model_json");
  }
  return coercePlan(parsed);
}
