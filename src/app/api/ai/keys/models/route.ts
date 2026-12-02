import { desktopCorsPreflight, withDesktopCors } from "@/lib/sync-auth";
import { aiError, aiJson, parseSmallJson, requireAIUser } from "@/lib/folio-ai/http";
import { AIRequestError } from "@/lib/folio-ai/errors";
import { isBYOKProviderId } from "@/lib/folio-ai/provider-catalog";
import { apiKeyProblem, cleanApiKey } from "@/lib/folio-ai/key-rules";
import { allowKeyAction, loadAIKey } from "@/lib/folio-ai/key-store";
import { listProviderModels } from "@/lib/folio-ai/provider-check";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** "Refresh list": the models the provider says this key can use. */
async function handlePOST(request: Request) {
  try {
    const user = await requireAIUser(request);
    if (!await allowKeyAction(user.id, "models", 20)) {
      throw new AIRequestError("That is a lot of requests in a short time. Wait a minute and try again.", 429, "too_many_requests");
    }
    const body = await parseSmallJson(request, 4_096);
    if (!isBYOKProviderId(body.provider)) throw new AIRequestError("Choose a provider first.", 400, "invalid_provider");
    const provider = body.provider;

    let apiKey: string;
    if (typeof body.apiKey === "string" && body.apiKey.trim()) {
      apiKey = cleanApiKey(body.apiKey);
      const problem = apiKeyProblem(provider, apiKey);
      if (problem) throw new AIRequestError(problem, 400, "invalid_api_key");
    } else {
      const saved = await loadAIKey(user.id, provider);
      if (!saved) throw new AIRequestError("Paste your API key first, then refresh the list.", 400, "api_key_required");
      apiKey = saved.apiKey;
    }
    const models = await listProviderModels(provider, apiKey);
    return aiJson({ models });
  } catch (error) {
    return aiError(error);
  }
}

/* Desktop app access: Bearer sign-in plus CORS (see src/lib/sync-auth.ts). */
export const POST = withDesktopCors(handlePOST);
export function OPTIONS(request: Request): Response { return desktopCorsPreflight(request); }
