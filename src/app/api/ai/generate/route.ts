import { desktopCorsPreflight, withDesktopCors } from "@/lib/sync-auth";
import { estimateTokenCount, FOLIO_AI_CONFIG } from "@/lib/folio-ai/config";
import { aiError, aiJson, parseSmallJson, requireAIUser } from "@/lib/folio-ai/http";
import { streamBYOKChat, type BYOKConfig } from "@/lib/folio-ai/byok-service";
import { resolveBYOKConfig } from "@/lib/folio-ai/resolve-config";
import { markGenerationDone, markGenerationLive } from "@/lib/folio-ai/live-generations";
import { claimProviderRequest, getAITaskById, touchAITaskHeartbeat } from "@/lib/folio-ai/tasks-service";
import { AIRequestError } from "@/lib/folio-ai/errors";
import { analyseReply, blockFromRepair, repairRequest, spliceRepair, stripProtocolBlocks } from "@/lib/folio-ai/intent-pipeline";
import { buildOperatingManual } from "@/lib/folio-ai/operating-manual";
import { buildWorkspaceContext } from "@/lib/folio-ai/workspace-context";
import { getAIPreferences } from "@/lib/folio-ai/preferences";
import { fitConversation } from "@/lib/folio-ai/conversation";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// Vercel: a long plan can take a minute or two to write; 300 s is the most any plan allows (with Fluid compute, which is on by default).
export const maxDuration = 300;

const TASK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_INPUT_TOKENS = FOLIO_AI_CONFIG.maxRequestTokens - FOLIO_AI_CONFIG.maxOutputTokens;
const MAX_INPUT_CHARACTERS = MAX_INPUT_TOKENS * FOLIO_AI_CONFIG.approximateCharactersPerToken;
// The chat the app sends is shortened to fit, never refused. These only stop abuse.
const MAX_MESSAGES = 40;
const MAX_MESSAGE_CHARACTERS = 24_000;
const MAX_BODY_BYTES = 200_000;
// How long we wait for the provider's first word. (The environment value exists so tests can use a short wait.)
const FIRST_TOKEN_TIMEOUT_MS = Number(process.env.FOLIO_AI_FIRST_TOKEN_TIMEOUT_MS) || FOLIO_AI_CONFIG.firstTokenTimeoutMilliseconds;
// The second try (fixing an unusable plan) has its own limit so a slow fix never takes the whole reply down with it.
const REPAIR_TIMEOUT_MS = Math.max(FIRST_TOKEN_TIMEOUT_MS * 2, 60_000);
const PROVIDER_TIMEOUT_MESSAGE = "Your AI provider is taking too long to answer. Try again, or pick a faster model in AI Settings.";
const PROVIDER_EMPTY_MESSAGE = "Your AI provider finished without writing a reply. Try again, or pick another model in AI Settings.";
const SNAPSHOT_UNAVAILABLE = "## Workspace snapshot\nThe workspace could not be read just now, so you cannot see the person's projects or tasks in this reply. Say so if the answer depends on them, and do not guess ids.";
const REPAIR_FAILED_NOTE = "I wrote a plan for this, but part of it was not in a form Folio can run, and my second try did not fix it. Nothing has been changed. Please send your request again, or ask for a smaller first step.";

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
    const body = await parseSmallJson(request, MAX_BODY_BYTES);
    if (typeof body.taskId !== "string" || !TASK_ID.test(body.taskId)) {
      throw new AIRequestError("An active Folio AI task is required.", 400, "task_required");
    }
    if (!Array.isArray(body.messages) || body.messages.length < 1 || body.messages.length > MAX_MESSAGES) {
      throw new AIRequestError("The conversation context is invalid.", 400, "invalid_messages");
    }

    const received: ChatMessage[] = [];
    for (const candidate of body.messages) {
      if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
        throw new AIRequestError("The conversation context is invalid.", 400, "invalid_messages");
      }
      const message = candidate as Record<string, unknown>;
      if (
        (message.role !== "system" && message.role !== "user" && message.role !== "assistant") ||
        typeof message.content !== "string" ||
        message.content.length === 0 ||
        message.content.length > MAX_MESSAGE_CHARACTERS
      ) {
        throw new AIRequestError("The conversation context is invalid.", 400, "invalid_messages");
      }
      received.push({ role: message.role, content: message.content });
    }
    // Folio AI's own instructions and the workspace snapshot are written here, on the server, every time.
    // Any "system" message an older app sends is ignored, so every app version behaves the same.
    const history = received.filter(message => message.role !== "system");
    if (history.length === 0 || history[history.length - 1].role !== "user") {
      throw new AIRequestError("A user message is required to generate a response.", 400, "user_message_required");
    }
    // True when the app is asking the AI to carry on a reply that was cut off: the plan can only be checked once it is whole.
    const resuming = body.resume === true;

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

    // What Folio AI knows: how to do its job, and the person's workspace as it is right now.
    let snapshot: string;
    try {
      snapshot = `## Workspace snapshot (read at ${new Date().toISOString()})\n${await buildWorkspaceContext(user)}`;
    } catch (error) {
      console.warn("[folio-ai] could not read the workspace for the snapshot:", error instanceof Error ? error.message : error);
      snapshot = SNAPSHOT_UNAVAILABLE;
    }
    // The name, presentation and style the person chose for their assistant. If they cannot be read, the defaults are used.
    const preferences = await getAIPreferences(user.id).then(result => result.preferences).catch(() => undefined);
    const system: ChatMessage = { role: "system", content: `${buildOperatingManual(preferences)}\n\n${snapshot}` };
    const conversation = fitConversation(history, Math.max(6_000, Math.min(FOLIO_AI_CONFIG.maxContextCharacters, MAX_INPUT_CHARACTERS - system.content.length)));
    const messages: ChatMessage[] = [system, ...conversation];
    const inputTokens = estimateTokenCount(messages.map(message => message.content).join("\n"));
    if (inputTokens > MAX_INPUT_TOKENS) {
      throw new AIRequestError("This conversation is too long to send in one request. Start a new chat or shorten the prompt.", 413, "context_too_large");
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
        let reply = "";
        const firstWordTimer = setTimeout(() => {
          timedOut = true;
          controller.abort(new Error(PROVIDER_TIMEOUT_MESSAGE));
        }, FIRST_TOKEN_TIMEOUT_MS);
        console.info(`[folio-ai] reply started provider=${config.provider} model=${config.model} task=${task.id}`);

        /**
         * A plan or a question block that is in the reply but cannot be used (cut off, bad JSON, a made-up id)
         * is sent back to the model once, asking for only that block again. Returns the whole corrected reply,
         * or null when the reply was fine.
         */
        const repairIfNeeded = async (): Promise<string | null> => {
          if (resuming) return null;
          const analysis = analyseReply(reply);
          if (!analysis.problem) return null;
          console.info(`[folio-ai] reply had an unusable block (${analysis.problem}); asking the model to fix it task=${task.id}`);
          send({ type: "stage", text: "Checking the plan and fixing a detail…" });
          const second = new AbortController();
          const stop = () => second.abort(controller.signal.reason);
          controller.signal.addEventListener("abort", stop, { once: true });
          const timer = setTimeout(() => second.abort(new Error("The second try took too long.")), REPAIR_TIMEOUT_MS);
          try {
            let fixed = "";
            await streamBYOKChat(config, {
              messages: [...messages, { role: "assistant", content: reply }, { role: "user", content: repairRequest(analysis.problem) }],
              signal: second.signal,
              maxOutputTokens: FOLIO_AI_CONFIG.maxOutputTokens,
              onToken: token => { fixed += token; },
            });
            const block = blockFromRepair(fixed);
            if (block) {
              const next = spliceRepair(reply, block);
              const again = analyseReply(next);
              if (!again.problem && (again.plan || again.questions)) {
                console.info(`[folio-ai] the unusable block was fixed task=${task.id}`);
                return next;
              }
              console.warn(`[folio-ai] the second try was still not usable (${again.problem ?? "no block"}) task=${task.id}`);
            } else {
              console.warn(`[folio-ai] the second try held no block task=${task.id}`);
            }
          } catch (error) {
            // The person pressing Stop ends the whole reply; any other problem with the second try only means "could not fix it".
            if (controller.signal.aborted) throw error;
            console.warn(`[folio-ai] the second try failed task=${task.id}:`, error instanceof Error ? error.message : error);
          } finally {
            clearTimeout(timer);
            controller.signal.removeEventListener("abort", stop);
          }
          const lead = stripProtocolBlocks(reply);
          return `${lead}${lead ? "\n\n" : ""}${REPAIR_FAILED_NOTE}`;
        };

        try {
          await streamBYOKChat(config, {
            messages,
            signal: controller.signal,
            maxOutputTokens: FOLIO_AI_CONFIG.maxOutputTokens,
            onToken: token => {
              if (!reply) {
                firstWordAt = Date.now();
                clearTimeout(firstWordTimer);
              }
              reply += token;
              send({ type: "token", text: token });
            },
            // Token counts from the provider are only passed on so the chat can show how long a reply is.
            onUsage: usage => {
              send({ type: "usage", promptTokens: usage.promptTokens, outputTokens: usage.outputTokens });
            },
          });
          if (!reply.trim()) throw new Error(PROVIDER_EMPTY_MESSAGE);
          console.info(`[folio-ai] reply finished provider=${config.provider} task=${task.id} firstWordMs=${firstWordAt - startedAt} totalMs=${Date.now() - startedAt}`);
          const corrected = await repairIfNeeded();
          if (corrected !== null) send({ type: "replace", text: corrected });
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
