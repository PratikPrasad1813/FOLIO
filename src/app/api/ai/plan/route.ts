import { desktopCorsPreflight, withDesktopCors } from "@/lib/sync-auth";
import { FOLIO_AI_CONFIG } from "@/lib/folio-ai/config";
import { aiError, aiJson, parseSmallJson, requireAIUser } from "@/lib/folio-ai/http";
import { executeWorkspaceAI } from "@/lib/folio-ai/byok-service";
import { resolveBYOKConfig } from "@/lib/folio-ai/resolve-config";
import { AIRequestError } from "@/lib/folio-ai/errors";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Structured BYOK planning endpoint.
 *
 * POST { prompt } using the person's own saved AI key (opened from the encrypted
 * store; apps older than V1.8 may still send it in the x-user-ai-* headers).
 * Returns a validated workspace plan: { intent, project, tasks[], summary }. The
 * server holds no provider key of its own and answers 400 `api_key_required`
 * when no key is saved.
 */
async function handlePOST(request: Request) {
  try {
    const user = await requireAIUser(request);
    const body = await parseSmallJson(request, 16_000);
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (prompt.length < 3 || prompt.length > FOLIO_AI_CONFIG.maxInputCharacters) {
      throw new AIRequestError("Describe what you would like to plan in a few words.", 400, "invalid_prompt");
    }
    const config = await resolveBYOKConfig(request, user.id);
    const plan = await executeWorkspaceAI(prompt, config);
    return aiJson({ result: plan, provider: config.provider, model: config.model });
  } catch (error) {
    return aiError(error);
  }
}

/* Desktop app access: Bearer sign-in plus CORS (see src/lib/sync-auth.ts). */
export const POST = withDesktopCors(handlePOST);
export function OPTIONS(request: Request): Response { return desktopCorsPreflight(request); }
