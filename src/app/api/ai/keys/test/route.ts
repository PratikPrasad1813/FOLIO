import { desktopCorsPreflight, withDesktopCors } from "@/lib/sync-auth";
import { aiError, aiJson, parseSmallJson, requireAIUser } from "@/lib/folio-ai/http";
import { AIRequestError } from "@/lib/folio-ai/errors";
import { BYOK_PROVIDERS, isBYOKProviderId } from "@/lib/folio-ai/provider-catalog";
import { apiKeyProblem, cleanApiKey, cleanModelId } from "@/lib/folio-ai/key-rules";
import { allowKeyAction, loadAIKey } from "@/lib/folio-ai/key-store";
import { testConnection } from "@/lib/folio-ai/provider-check";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * "Test connection": sends one tiny message with the key that was just pasted, or
 * with the saved key when none is sent, and says in plain English whether it worked.
 * The answer is always HTTP 200 with `ok` true or false, so the screen can show it.
 */
async function handlePOST(request: Request) {
  try {
    const user = await requireAIUser(request);
    if (!await allowKeyAction(user.id, "test", 12)) {
      throw new AIRequestError("That is a lot of tests in a short time. Wait a minute and try again.", 429, "too_many_requests");
    }
    const body = await parseSmallJson(request, 4_096);
    if (!isBYOKProviderId(body.provider)) throw new AIRequestError("Choose a provider first.", 400, "invalid_provider");
    const provider = body.provider;
    const model = cleanModelId(body.model, BYOK_PROVIDERS[provider].defaultModel);

    let apiKey: string;
    if (typeof body.apiKey === "string" && body.apiKey.trim()) {
      apiKey = cleanApiKey(body.apiKey);
      const problem = apiKeyProblem(provider, apiKey);
      if (problem) return aiJson({ ok: false, code: "invalid_api_key", message: problem });
    } else {
      const saved = await loadAIKey(user.id, provider);
      if (!saved) return aiJson({ ok: false, code: "api_key_required", message: "Paste your API key first, then test it." });
      apiKey = saved.apiKey;
    }
    return aiJson(await testConnection({ provider, apiKey, model }));
  } catch (error) {
    return aiError(error);
  }
}

/* Desktop app access: Bearer sign-in plus CORS (see src/lib/sync-auth.ts). */
export const POST = withDesktopCors(handlePOST);
export function OPTIONS(request: Request): Response { return desktopCorsPreflight(request); }
