import { desktopCorsPreflight, withDesktopCors } from "@/lib/sync-auth";
import { aiError, aiJson, requireAIUser } from "@/lib/folio-ai/http";
import { legacyUsage } from "@/lib/folio-ai/legacy-usage";

export const dynamic = "force-dynamic";

/**
 * Folio AI has no usage limits (people bring their own key). This route only
 * exists so desktop apps older than V1.5, which still ask for it, keep working.
 * It always answers "nothing used, nothing limited" and stores nothing.
 */
async function handleGET(request: Request) {
  try {
    await requireAIUser(request);
    return aiJson({ usage: legacyUsage() });
  } catch (error) { return aiError(error); }
}

/* Desktop app access: Bearer sign-in plus CORS (see src/lib/sync-auth.ts). */
export const GET = withDesktopCors(handleGET);
export function OPTIONS(request: Request): Response { return desktopCorsPreflight(request); }
