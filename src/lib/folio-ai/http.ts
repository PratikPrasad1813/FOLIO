import { AuthenticationError, bearerToken, requireUser, sameOrigin } from "@/lib/auth";
import { AIRequestError } from "@/lib/folio-ai/errors";

/**
 * Resolve the signed-in user for a Folio AI request.
 *  - Desktop app: `Authorization: Bearer <token>`. The token is the only
 *    credential (no ambient cookies), so no cross-site check is needed.
 *  - Web app: the session cookie, from the Folio site itself only.
 */
export async function requireAIUser(request: Request) {
  if (bearerToken(request.headers.get("authorization"))) return requireUser();
  if (!sameOrigin(request) || request.headers.get("sec-fetch-site") === "cross-site") {
    throw new AIRequestError("This AI request is not allowed.", 403, "forbidden");
  }
  return requireUser();
}
export async function parseSmallJson(request: Request, maxBytes = 2_048): Promise<Record<string, unknown>> {
  if (Number(request.headers.get("content-length") || 0) > maxBytes) throw new AIRequestError("The request is too large.", 413, "payload_too_large");
  const text = await request.text();
  if (text.length > maxBytes) throw new AIRequestError("The request is too large.", 413, "payload_too_large");
  try {
    const body: unknown = JSON.parse(text);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("object");
    return body as Record<string, unknown>;
  } catch {
    throw new AIRequestError("Please send valid JSON.", 400, "invalid_json");
  }
}
export function aiJson(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "private, no-store", Vary: "Cookie" } });
}
export function aiError(error: unknown) {
  if (error instanceof AIRequestError) return aiJson({ error: error.message, code: error.code }, error.status);
  if (error instanceof AuthenticationError) return aiJson({ error: error.message, code: "unauthorized" }, 401);
  console.error("Folio AI request failed:", error);
  return aiJson({ error: "Folio AI ran into a problem on our side. Your work is safe — please try again in a moment." }, 500);
}
