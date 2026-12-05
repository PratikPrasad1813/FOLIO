import { desktopCorsPreflight, withDesktopCors } from "@/lib/sync-auth";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { activities } from "@/db/schema";
import { requireUser, publicUser, sameOrigin } from "@/lib/auth";
import { loadWorkspaceData, runWorkspaceMutation, workspaceErrorResult, type Method } from "@/lib/workspace-service";
import { apiFailure } from "@/lib/api-errors";

export const dynamic = "force-dynamic";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function handleGET(request: Request) {
  try {
    const user = await requireUser();
    if (!user) return Response.json({ error: "Please sign in to see your workspace." }, { status: 401 });
    const params = new URL(request.url).searchParams;
    const taskActivity = params.get("taskActivity");
    if (taskActivity !== null) {
      if (!uuid.test(taskActivity)) return Response.json({ error: "Invalid task ID." }, { status: 400 });
      const list = await db.select().from(activities).where(and(eq(activities.userId, user.id), eq(activities.taskId, taskActivity))).orderBy(desc(activities.createdAt)).limit(60);
      return Response.json({ activities: list }, { headers: { "Cache-Control": "no-store" } });
    }
    const projectActivity = params.get("projectActivity");
    if (projectActivity !== null) {
      if (!uuid.test(projectActivity)) return Response.json({ error: "Invalid project ID." }, { status: 400 });
      const list = await db.select().from(activities).where(and(eq(activities.userId, user.id), eq(activities.projectId, projectActivity))).orderBy(desc(activities.createdAt)).limit(60);
      return Response.json({ activities: list }, { headers: { "Cache-Control": "no-store" } });
    }
    const workspace = await loadWorkspaceData(user.id);
    const { timezone, ...lists } = workspace;
    return Response.json({ user: { ...publicUser(user), timezone }, ...lists }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { console.error("Workspace load failed:", error); return apiFailure(error, "Folio couldn’t load your workspace. Please try again in a moment."); }
}

async function mutate(request: Request, method: Method) {
  if (!sameOrigin(request)) return Response.json({ error: "Folio blocked that request because it did not come from the Folio app. Please reload the page and try again." }, { status: 403 });
  try {
    const user = await requireUser();
    if (!user) return Response.json({ error: "Your session expired. Please refresh and sign in." }, { status: 401 });
    const body = await request.json();
    const result = await runWorkspaceMutation(user.id, method, body);
    return Response.json(result.body, { status: result.status });
  } catch (error) {
    const known = workspaceErrorResult(error);
    if (known) return Response.json(known.body, { status: known.status });
    console.error("Workspace mutation failed:", error);
    return apiFailure(error, "Folio couldn’t save that change. Please try again.");
  }
}
async function handlePOST(request: Request) { return mutate(request, "POST"); }
async function handlePATCH(request: Request) { return mutate(request, "PATCH"); }
async function handleDELETE(request: Request) { return mutate(request, "DELETE"); }

/* Desktop app access: Bearer sign-in plus CORS (see src/lib/sync-auth.ts). */
export const GET = withDesktopCors(handleGET);
export const POST = withDesktopCors(handlePOST);
export const PATCH = withDesktopCors(handlePATCH);
export const DELETE = withDesktopCors(handleDELETE);
export function OPTIONS(request: Request): Response { return desktopCorsPreflight(request); }
