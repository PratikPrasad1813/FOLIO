import { desktopCorsPreflight, withDesktopCors } from "@/lib/sync-auth";
import { estimateTokenCount, FOLIO_AI_CONFIG } from "@/lib/folio-ai/config";
import { aiError, aiJson, parseSmallJson, requireAIUser } from "@/lib/folio-ai/http";
import { streamBYOKChat, type BYOKConfig } from "@/lib/folio-ai/byok-service";
import { resolveBYOKConfig } from "@/lib/folio-ai/resolve-config";
import { markGenerationDone, markGenerationLive } from "@/lib/folio-ai/live-generations";
import { claimProviderRequest, getAITaskById, touchAITaskHeartbeat } from "@/lib/folio-ai/tasks-service";
import { AIRequestError } from "@/lib/folio-ai/errors";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const TASK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_INPUT_TOKENS = FOLIO_AI_CONFIG.maxRequestTokens - FOLIO_AI_CONFIG.maxOutputTokens;
// How long we wait for the provider's first word. (The environment value exists so tests can use a short wait.)
const FIRST_TOKEN_TIMEOUT_MS = Number(process.env.FOLIO_AI_FIRST_TOKEN_TIMEOUT_MS) || FOLIO_AI_CONFIG.firstTokenTimeoutMilliseconds;
const PROVIDER_TIMEOUT_MESSAGE = "Your AI provider is taking too long to answer. Try again, or pick a faster model in AI Settings.";
const PROVIDER_EMPTY_MESSAGE = "Your AI provider finished without writing a reply. Try again, or pick another model in AI Settings.";

interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/**
 * GET: reports whether a usable AI key is saved (or, for apps older than V1.8,
 * sent in the request headers). The key itself is never returned.
 */
async function handleGET(request: Request) {
  try {
    const user = await requireAIUser(request);
    let configured = false;
    let provider = "";
    let model = "";
    try {
      const config = await resolveBYOKConfig(request, user.id);
      configured = true;
      provider = config.provider;
      model = config.model;
    } catch (error) {
      // "No key yet" is a normal answer; anything else (for example a server without an encryption key) must be shown.
      if (!(error instanceof AIRequestError) || error.code !== "api_key_required") throw error;
    }
    return aiJson({ configured, provider, model });
  } catch (error) {
    return aiError(error);
  }
}

async function handlePOST(request: Request) {
  try {
    const user = await requireAIUser(request);
    const body = await parseSmallJson(request, 32_000);
    if (typeof body.taskId !== "string" || !TASK_ID.test(body.taskId)) {
      throw new AIRequestError("An active Folio AI task is required.", 400, "task_required");
    }
    if (!Array.isArray(body.messages) || body.messages.length < 1 || body.messages.length > 12) {
      throw new AIRequestError("The conversation context is invalid.", 400, "invalid_messages");
    }

    const messages: ChatMessage[] = [];
    let inputCharacters = 0;
    for (const candidate of body.messages) {
      if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
        throw new AIRequestError("The conversation context is invalid.", 400, "invalid_messages");
      }
      const message = candidate as Record<string, unknown>;
      if (
        (message.role !== "system" && message.role !== "user" && message.role !== "assistant") ||
        typeof message.content !== "string" ||
        message.content.length === 0 ||
        message.content.length > 12_288
      ) {
        throw new AIRequestError("The conversation context is invalid.", 400, "invalid_messages");
      }
      inputCharacters += message.content.length;
      messages.push({ role: message.role, content: message.content });
    }
    const inputTokens = estimateTokenCount(messages.map(message => message.content).join("\n"));
    if (inputTokens > MAX_INPUT_TOKENS || inputCharacters > MAX_INPUT_TOKENS * FOLIO_AI_CONFIG.approximateCharactersPerToken) {
      throw new AIRequestError("This conversation is too long to send in one request. Start a new chat or shorten the prompt.", 413, "context_too_large");
    }
    if (!messages.some(message => message.role === "user")) {
      throw new AIRequestError("A user message is required to generate a response.", 400, "user_message_required");
    }

    // BYOK: the person's own key, opened from the encrypted store. Never from the server environment.
    const config: BYOKConfig = await resolveBYOKConfig(request, user.id);

    const task = await getAITaskById(user.id, body.taskId);
    // "queued" is the fresh state right after POST /api/ai/tasks: the first
    // generation request always arrives before any heartbeat could mark the
    // row "running". claimProviderRequest activates it atomically below.
    if (!task || (task.status !== "running" && task.status !== "queued")) {
      throw new AIRequestError("This Folio AI task is no longer active. Start a new message and try again.", 409, "task_not_active");
    }
    if (!await claimProviderRequest(user.id, task.id)) {
      throw new AIRequestError("This task has already started an AI request. Start a new message to retry.", 409, "request_already_started");
    }

    const controller = new AbortController();
    const abortUpstream = () => controller.abort(request.signal.reason);
    request.signal.addEventListener("abort", abortUpstream, { once: true });

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(streamController) {
        const send = (payload: Record<string, unknown>) => {
          streamController.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        };
        // From here until the reply ends, this server vouches for the task: the task checker
        // never calls a reply that is still streaming "stopped", and the check-in below keeps
        // the database record fresh as well.
        markGenerationLive(task.id);
        const checkIn = () => {
          touchAITaskHeartbeat(user.id, task.id).catch(error => {
            console.warn("[folio-ai] could not refresh a task's check-in:", error instanceof Error ? error.message : error);
          });
        };
        checkIn();
        const keepAlive = setInterval(checkIn, FOLIO_AI_CONFIG.serverHeartbeatIntervalMilliseconds);
        const startedAt = Date.now();
        let firstWordAt = 0;
        let timedOut = false;
        let receivedText = false;
        const firstWordTimer = setTimeout(() => {
          timedOut = true;
          controller.abort(new Error(PROVIDER_TIMEOUT_MESSAGE));
        }, FIRST_TOKEN_TIMEOUT_MS);
        console.info(`[folio-ai] reply started provider=${config.provider} model=${config.model} task=${task.id}`);
        try {
          await streamBYOKChat(config, {
            messages,
            signal: controller.signal,
            maxOutputTokens: FOLIO_AI_CONFIG.maxOutputTokens,
            onToken: token => {
              if (!receivedText) {
                receivedText = true;
                firstWordAt = Date.now();
                clearTimeout(firstWordTimer);
              }
              send({ type: "token", text: token });
            },
            // Token counts from the provider are only passed on so the chat can show how long a reply is.
            onUsage: usage => {
              send({ type: "usage", promptTokens: usage.promptTokens, outputTokens: usage.outputTokens });
            },
          });
          if (!receivedText) throw new Error(PROVIDER_EMPTY_MESSAGE);
          console.info(`[folio-ai] reply finished provider=${config.provider} task=${task.id} firstWordMs=${firstWordAt - startedAt} totalMs=${Date.now() - startedAt}`);
          streamController.close();
        } catch (error) {
          controller.abort(error);
          const message = timedOut
            ? PROVIDER_TIMEOUT_MESSAGE
            : error instanceof Error ? error.message.slice(0, 400) : "Your AI provider stream ended unexpectedly.";
          try {
            send({ type: "error", message });
          } catch {
            // stream already closed
          }
          console.error(`[folio-ai] reply failed provider=${config.provider} model=${config.model} task=${task.id} afterMs=${Date.now() - startedAt}${timedOut ? " (no first word)" : ""}:`, error instanceof Error ? error.message : error);
          // Close normally (not with an error) so the browser still receives the message above;
          // an errored stream throws away anything the browser has not read yet.
          try {
            streamController.close();
          } catch {
            // already closed
          }
        } finally {
          clearTimeout(firstWordTimer);
          clearInterval(keepAlive);
          markGenerationDone(task.id);
          request.signal.removeEventListener("abort", abortUpstream);
        }
      },
      async cancel(reason) {
        controller.abort(reason);
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "private, no-store, no-transform",
        "X-Content-Type-Options": "nosniff",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (error) {
    return aiError(error);
  }
}

/* Desktop app access: Bearer sign-in plus CORS (see src/lib/sync-auth.ts). */
export const GET = withDesktopCors(handleGET);
export const POST = withDesktopCors(handlePOST);
export function OPTIONS(request: Request): Response { return desktopCorsPreflight(request); }
