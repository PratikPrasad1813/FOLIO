import { desktopCorsPreflight, withDesktopCors } from "@/lib/sync-auth";
import { aiError, aiJson, parseSmallJson, requireAIUser } from "@/lib/folio-ai/http";
import { AIRequestError } from "@/lib/folio-ai/errors";
import { isBYOKProviderId } from "@/lib/folio-ai/provider-catalog";
import { allowKeyAction, deleteAIKey, getKeyStatus, saveAIKey } from "@/lib/folio-ai/key-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * The person's saved AI keys. Keys are sealed on the server (see @/lib/secret-vault)
 * and are never sent back: every answer carries only the provider, the model and the
 * last four characters.
 */

async function handleGET(request: Request) {
  try {
    const user = await requireAIUser(request);
    return aiJson(await getKeyStatus(user.id));
  } catch (error) {
    return aiError(error);
  }
}

async function handlePUT(request: Request) {
  try {
    const user = await requireAIUser(request);
    if (!await allowKeyAction(user.id, "save", 30)) {
      throw new AIRequestError("That is a lot of changes in a short time. Wait a minute and try again.", 429, "too_many_requests");
    }
    const body = await parseSmallJson(request, 4_096);
    if (!isBYOKProviderId(body.provider)) throw new AIRequestError("Choose a provider first.", 400, "invalid_provider");
    if (body.apiKey !== undefined && typeof body.apiKey !== "string") throw new AIRequestError("Paste your API key first.", 400, "invalid_api_key");
    if (body.model !== undefined && typeof body.model !== "string") throw new AIRequestError("That model name is not valid.", 400, "invalid_model");
    await saveAIKey(user.id, {
      provider: body.provider,
      apiKey: body.apiKey as string | undefined,
      model: body.model as string | undefined,
      makeActive: body.makeActive !== false,
    });
    return aiJson(await getKeyStatus(user.id));
  } catch (error) {
    return aiError(error);
  }
}

async function handleDELETE(request: Request) {
  try {
    const user = await requireAIUser(request);
    const provider = new URL(request.url).searchParams.get("provider");
    if (!isBYOKProviderId(provider)) throw new AIRequestError("Choose which provider’s key to remove.", 400, "invalid_provider");
    await deleteAIKey(user.id, provider);
    return aiJson(await getKeyStatus(user.id));
  } catch (error) {
    return aiError(error);
  }
}

/* Desktop app access: Bearer sign-in plus CORS (see src/lib/sync-auth.ts). */
export const GET = withDesktopCors(handleGET);
export const PUT = withDesktopCors(handlePUT);
export const DELETE = withDesktopCors(handleDELETE);
export function OPTIONS(request: Request): Response { return desktopCorsPreflight(request); }
