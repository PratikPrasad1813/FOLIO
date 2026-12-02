import { AIRequestError } from "@/lib/folio-ai/errors";
import { requireBYOKConfig, type BYOKConfig } from "@/lib/folio-ai/byok-service";
import { loadAIKey } from "@/lib/folio-ai/key-store";

/**
 * The AI key to use for a request.
 *
 * Normally it is the person's saved key, opened from the encrypted store on the
 * server: the browser sends no key at all. Folio apps older than V1.8 still send the
 * key in request headers; that is honoured so they keep working until they update.
 */
export async function resolveBYOKConfig(request: Request, userId: string): Promise<BYOKConfig> {
  if (request.headers.get("x-user-ai-key")) return requireBYOKConfig(request);
  const saved = await loadAIKey(userId);
  if (!saved) throw new AIRequestError("Please add your API key in AI Settings.", 400, "api_key_required");
  return saved;
}
