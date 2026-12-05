/**
 * Runs an approved Folio AI plan.
 *
 * Everything happens inside this server, straight on the database, for the person who is signed in.
 * (It used to call the server's own web address. On hosts like Render and Vercel that address is
 * internal, so every plan ended with "fetch failed".)
 *
 * A plan is a list of steps. A step that creates something can be given a short name ("ref"), and
 * later steps point at it as "$name": that is how tasks end up in the right milestone and project.
 * A step that fails never stops the others, except those that need what it was going to create.
 */
import { getZonedParts } from "@/lib/timezone";
import { DATABASE_UNAVAILABLE_USER_MESSAGE } from "@/db";
import { databaseOutage } from "@/lib/api-errors";
import { ACTION_BY_ID, PLAN_REF_REGEX, type AIActionDefinition } from "@/lib/folio-ai/actions";
import type { AIActionResult } from "@/lib/folio-ai/types";
import { formatDate, type Project, type Task } from "@/lib/types";
import { loadWorkspaceData, runWorkspaceMutation, workspaceErrorResult, type Method } from "@/lib/workspace-service";
import { globalSearch } from "@/lib/search-service";
import { queryText, searchScope, SearchInputError } from "@/lib/search-types";
import { processUserReminders, removeTaskReminder, rowToTaskReminder, upsertTaskReminder } from "@/lib/reminder-processor";
import { db } from "@/db";
import { taskReminders } from "@/db/schema";
import { and, eq } from "drizzle-orm";

type User = { id: string };
type Kind = "project" | "milestone" | "task" | "idea" | "subtask";
type Row = Record<string, unknown>;

class ActionExecutionError extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ID_KEYS: Record<string, Kind> = { projectId: "project", milestoneId: "milestone", taskId: "task", ideaId: "idea", subtaskId: "subtask" };
const KIND_WORDS: Record<Kind, string> = { project: "project", milestone: "milestone", task: "task", idea: "idea", subtask: "sub-task" };
const quote = (value: unknown) => `“${String(value ?? "")}”`;
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

interface Created { kind: Kind; id: string; name: string }

interface Context {
  userId: string;
  request: Request;
  /** Things this plan has created, by the name ("ref") the plan gave them. */
  refs: Map<string, Created>;
  /** Refs whose creating step failed, so a later step can say why it was skipped. */
  failedRefs: Set<string>;
  lastByKind: Partial<Record<Kind, Created>>;
  /** The thing the n-th step created, for `$0`-style references. */
  byIndex: Map<number, Created>;
  index: number;
}

function remember(ctx: Context, kind: Kind, item: Row, name: string, ref?: unknown) {
  const created: Created = { kind, id: String(item.id), name };
  ctx.lastByKind[kind] = created;
  ctx.byIndex.set(ctx.index, created);
  if (typeof ref === "string" && ref) ctx.refs.set(ref.replace(/^\$/, "").toLowerCase(), created);
}

function failRef(ctx: Context, ref: unknown) {
  if (typeof ref === "string" && ref) ctx.failedRefs.add(ref.replace(/^\$/, "").toLowerCase());
}

/** Turns `$name` into the real id of the thing an earlier step created. Real ids pass through unchanged. */
function resolveId(ctx: Context, value: unknown, expected: Kind): unknown {
  if (typeof value !== "string") return value;
  const text = value.trim();
  if (UUID.test(text)) return text;
  if (!PLAN_REF_REGEX.test(text)) return text;
  const name = text.replace(/^\$/, "").replace(/\.id$/i, "").toLowerCase();
  let found = ctx.refs.get(name);
  if (!found) {
    const kindWord = /^(?:last_|create_|new_)?(project|milestone|task|idea|subtask)s?$/.exec(name)?.[1] as Kind | undefined;
    if (kindWord) found = ctx.lastByKind[kindWord];
    else if (name === "convert_idea") found = ctx.lastByKind.project;
    else if (name === "prev" || name === "previous") found = ctx.byIndex.get(ctx.index - 1);
    else if (/^\d+$/.test(name)) found = ctx.byIndex.get(Number(name));
  }
  if (!found) {
    throw new ActionExecutionError(
      ctx.failedRefs.has(name)
        ? `Skipped: it needs “$${name}”, and the step that creates it did not finish.`
        : `Skipped: “$${name}” does not point at anything this plan has created yet.`,
    );
  }
  if (found.kind !== expected) throw new ActionExecutionError(`Skipped: “$${name}” is a ${KIND_WORDS[found.kind]}, but a ${KIND_WORDS[expected]} is needed here.`);
  return found.id;
}

/** Resolves every id (and `$ref`) in a step's parameters, including those inside lists of tasks. */
function resolveParams(ctx: Context, params: Row): Row {
  const out: Row = { ...params };
  for (const [key, kind] of Object.entries(ID_KEYS)) {
    if (key in out && out[key]) out[key] = resolveId(ctx, out[key], kind);
  }
  if (Array.isArray(out.taskIds)) out.taskIds = out.taskIds.map(id => resolveId(ctx, id, "task"));
  return out;
}

/* ------------------------------------------------------------------ */
/* Talking to the workspace                                            */
/* ------------------------------------------------------------------ */

function plainFailure(error: unknown): ActionExecutionError {
  if (error instanceof ActionExecutionError) return error;
  const known = workspaceErrorResult(error);
  if (known) return new ActionExecutionError(String(known.body.error));
  if (error instanceof SearchInputError) return new ActionExecutionError(error.message);
  if (databaseOutage(error)) return new ActionExecutionError(DATABASE_UNAVAILABLE_USER_MESSAGE);
  console.error("[folio-ai] an approved action failed:", error);
  return new ActionExecutionError("Folio couldn’t save that change just now. Your other work is safe; try this step again in a moment.");
}

async function mutate(ctx: Context, kind: string, method: Method, id?: unknown, data?: Row, extra?: Row): Promise<Row> {
  try {
    const result = await runWorkspaceMutation(
      ctx.userId,
      method,
      { kind, ...(typeof id === "string" && id ? { id } : {}), ...(data !== undefined ? { data } : {}), ...(extra ?? {}) },
      { deferReminders: true },
    );
    if (result.status >= 400) throw new ActionExecutionError(String(result.body.error ?? "Folio couldn’t make that change."));
    return result.body as Row;
  } catch (error) {
    throw plainFailure(error);
  }
}

const without = (params: Row, ...keys: string[]): Row => Object.fromEntries(Object.entries(params).filter(([key]) => !keys.includes(key)));
const item = (body: Row): Row => (body.item && typeof body.item === "object" ? (body.item as Row) : {});

/** Workspace figures, worked out for today in the person's own timezone. */
function today(timezone: string) {
  return getZonedParts(new Date(), timezone || "UTC").dateKey;
}

/* ------------------------------------------------------------------ */
/* Steps                                                               */
/* ------------------------------------------------------------------ */

async function createOneTask(ctx: Context, raw: Row, defaultProject: unknown): Promise<Row> {
  const data = without(raw, "ref", "reminder");
  if (!data.projectId && defaultProject) data.projectId = defaultProject;
  if (data.projectId) data.projectId = resolveId(ctx, data.projectId, "project");
  if (data.milestoneId) data.milestoneId = resolveId(ctx, data.milestoneId, "milestone");
  // Only an explicit reminder is passed on; otherwise the person's own default reminder setting applies.
  const reminder = raw.reminder as Row | undefined;
  if (reminder && reminder.enabled === true) data.reminder = reminder;
  if (Array.isArray(data.subtasks) && data.subtasks.length === 0) delete data.subtasks;
  return mutate(ctx, "tasks", "POST", undefined, data);
}

async function runStep(ctx: Context, action: AIActionDefinition, params: Row): Promise<AIActionResult> {
  const ok = (summary: string, result?: unknown): AIActionResult => ({ actionId: action.id, ok: true, summary, result });
  switch (action.id) {
    /* Projects */
    case "create_project": {
      const body = await mutate(ctx, "projects", "POST", undefined, without(params, "ref"));
      const created = item(body);
      remember(ctx, "project", created, String(created.name), params.ref);
      return ok(`Created project ${quote(created.name)}.`, { id: created.id, name: created.name });
    }
    case "update_project": {
      const body = await mutate(ctx, "projects", "PATCH", params.projectId, without(params, "projectId"));
      return ok(`Updated project ${quote(item(body).name)}.`, { id: item(body).id });
    }
    case "archive_project":
    case "restore_project": {
      const body = await mutate(ctx, "projects", "PATCH", params.projectId, { archived: params.archived });
      return ok(item(body).archived ? `Archived ${quote(item(body).name)}.` : `Restored ${quote(item(body).name)}.`, { id: item(body).id });
    }
    case "delete_project": {
      const body = await mutate(ctx, "projects", "DELETE", params.projectId);
      return ok(`Deleted project ${quote(item(body).name)}.`, { deleted: true });
    }

    /* Milestones */
    case "create_milestone": {
      const body = await mutate(ctx, "milestones", "POST", undefined, without(params, "ref"));
      const created = item(body);
      remember(ctx, "milestone", created, String(created.title), params.ref);
      return ok(`Added milestone ${quote(created.title)}.`, { id: created.id });
    }
    case "create_milestones": {
      const projectId = params.projectId;
      const made: string[] = [];
      const failed: string[] = [];
      for (const raw of (params.milestones as Row[]) ?? []) {
        try {
          const body = await mutate(ctx, "milestones", "POST", undefined, { ...without(raw, "ref"), projectId });
          const created = item(body);
          remember(ctx, "milestone", created, String(created.title), raw.ref);
          made.push(String(created.title));
        } catch (error) {
          failRef(ctx, raw.ref);
          failed.push(`${quote(raw.title)}: ${error instanceof Error ? error.message : "could not be added"}`);
        }
      }
      if (!made.length) throw new ActionExecutionError(`No milestones were added. ${failed.join("; ")}`);
      return ok(`Added ${plural(made.length, "milestone")}${failed.length ? `; ${failed.length} failed (${failed.join("; ")})` : ""}.`, { created: made.length, failed: failed.length });
    }
    case "update_milestone":
    case "complete_milestone": {
      const body = await mutate(ctx, "milestones", "PATCH", params.milestoneId, without(params, "milestoneId"));
      const done = item(body);
      return ok(action.id === "complete_milestone" ? `Reached milestone ${quote(done.title)}.` : `Updated milestone ${quote(done.title)}.`, { id: done.id });
    }
    case "delete_milestone": {
      const body = await mutate(ctx, "milestones", "DELETE", params.milestoneId);
      return ok(`Removed milestone ${quote(item(body).title)}.`, { deleted: true });
    }

    /* Tasks */
    case "create_task": {
      const body = await createOneTask(ctx, params, null);
      const created = item(body);
      remember(ctx, "task", created, String(created.title), params.ref);
      const steps = Array.isArray(body.subtasks) ? body.subtasks.length : 0;
      return ok(`Created task ${quote(created.title)}${steps ? ` with ${plural(steps, "sub-task")}` : ""}.`, { id: created.id, title: created.title });
    }
    case "create_tasks": {
      // When the plan just created a project and a task names none, the task belongs to that project.
      const defaultProject = params.projectId ? resolveId(ctx, params.projectId, "project") : ctx.lastByKind.project?.id ?? null;
      const made: string[] = [];
      let steps = 0;
      const failed: string[] = [];
      for (const raw of (params.tasks as Row[]) ?? []) {
        try {
          const body = await createOneTask(ctx, raw, defaultProject);
          const created = item(body);
          remember(ctx, "task", created, String(created.title), raw.ref);
          made.push(String(created.title));
          steps += Array.isArray(body.subtasks) ? body.subtasks.length : 0;
        } catch (error) {
          failRef(ctx, raw.ref);
          failed.push(`${quote(raw.title)}: ${error instanceof Error ? error.message : "could not be created"}`);
        }
      }
      if (!made.length) throw new ActionExecutionError(`No tasks were created. ${failed.join("; ")}`);
      const where = ctx.lastByKind.project && defaultProject === ctx.lastByKind.project.id ? ` in ${quote(ctx.lastByKind.project.name)}` : "";
      const extra = steps ? ` with ${plural(steps, "sub-task")}` : "";
      return failed.length
        ? ok(`Created ${made.length} of ${made.length + failed.length} tasks${where}${extra}. ${failed.length} failed (${failed.join("; ")}).`, { created: made.length, failed: failed.length })
        : ok(`Created ${plural(made.length, "task")}${where}${extra}.`, { created: made.length });
    }
    case "update_task": {
      const body = await mutate(ctx, "tasks", "PATCH", params.taskId, without(params, "taskId"));
      return ok(`Updated task ${quote(item(body).title)}.`, { id: item(body).id });
    }
    case "update_tasks": {
      const ids = (params.taskIds as string[]) ?? [];
      const body = await mutate(ctx, "tasks", "PATCH", undefined, without(params, "taskIds"), { ids });
      const count = Array.isArray(body.items) ? body.items.length : ids.length;
      return ok(`Updated ${plural(count, "task")}.`, { updated: count });
    }
    case "complete_task": {
      const body = await mutate(ctx, "tasks", "PATCH", params.taskId, { status: "done" });
      return ok(`Completed task ${quote(item(body).title)}.`, { id: item(body).id });
    }
    case "reopen_task": {
      const body = await mutate(ctx, "tasks", "PATCH", params.taskId, { completed: false });
      return ok(`Reopened task ${quote(item(body).title)}.`, { id: item(body).id });
    }
    case "delete_task": {
      const body = await mutate(ctx, "tasks", "DELETE", params.taskId);
      return ok(`Deleted task ${quote(item(body).title)}.`, { deleted: true });
    }
    case "delete_tasks": {
      const ids = params.taskIds as string[];
      const body = await mutate(ctx, "tasks", "DELETE", undefined, undefined, { ids });
      const count = Array.isArray(body.deleted) ? body.deleted.length : ids.length;
      return ok(`Deleted ${plural(count, "task")}.`, { deleted: count });
    }

    /* Sub-tasks */
    case "create_subtasks": {
      let added = 0;
      for (const title of params.titles as string[]) {
        await mutate(ctx, "subtasks", "POST", undefined, { taskId: params.taskId, title });
        added++;
      }
      return ok(`Added ${plural(added, "sub-task")}.`, { added });
    }
    case "update_subtask": {
      const body = await mutate(ctx, "subtasks", "PATCH", params.subtaskId, without(params, "subtaskId"));
      return ok(params.completed === true ? `Checked off ${quote(item(body).title)}.` : `Updated sub-task ${quote(item(body).title)}.`, { id: item(body).id });
    }
    case "delete_subtask": {
      const body = await mutate(ctx, "subtasks", "DELETE", params.subtaskId);
      return ok(`Removed sub-task ${quote(item(body).title)}.`, { deleted: true });
    }

    /* Ideas */
    case "create_idea": {
      const body = await mutate(ctx, "ideas", "POST", undefined, without(params, "ref"));
      const created = item(body);
      remember(ctx, "idea", created, String(created.title), params.ref);
      return ok(`Captured idea ${quote(created.title)}.`, { id: created.id });
    }
    case "update_idea": {
      const body = await mutate(ctx, "ideas", "PATCH", params.ideaId, without(params, "ideaId"));
      return ok(`Updated idea ${quote(item(body).title)}.`, { id: item(body).id });
    }
    case "delete_idea": {
      const body = await mutate(ctx, "ideas", "DELETE", params.ideaId);
      return ok(`Deleted idea ${quote(item(body).title)}.`, { deleted: true });
    }
    case "convert_idea": {
      const body = await mutate(ctx, "ideas", "POST", params.ideaId, { action: "convert", id: params.ideaId }, { action: "convert" });
      const created = item(body);
      remember(ctx, "project", created, String(created.name), params.ref);
      return ok(`Turned the idea into project ${quote(created.name)}.`, { id: created.id, name: created.name });
    }

    /* Looking things up */
    case "search_workspace": {
      try {
        const found = (await globalSearch(ctx.userId, queryText(String(params.query)), searchScope(String(params.scope ?? "all")), 8)) as { groups?: { label?: string; items?: { title?: string; name?: string }[] }[] };
        const names = (found.groups ?? []).flatMap(group => (group.items ?? []).map(entry => entry.title ?? entry.name ?? "")).filter(Boolean);
        return ok(names.length ? `Found ${plural(names.length, "match")}: ${names.slice(0, 6).map(quote).join(", ")}${names.length > 6 ? "…" : ""}.` : `Nothing matched ${quote(params.query)}.`, found);
      } catch (error) {
        throw plainFailure(error);
      }
    }
    case "workspace_summary":
    case "task_report":
    case "project_report":
      return readReport(ctx, action.id);

    default:
      throw new ActionExecutionError(`“${action.id}” is not something Folio AI can do yet.`);
  }
}

async function readReport(ctx: Context, id: string): Promise<AIActionResult> {
  let workspace;
  try {
    workspace = await loadWorkspaceData(ctx.userId);
  } catch (error) {
    throw plainFailure(error);
  }
  const projects = workspace.projects as unknown as Project[];
  const tasks = workspace.tasks as unknown as Task[];
  const date = today(workspace.timezone);
  const open = tasks.filter(task => !task.completed);
  const overdue = open.filter(task => task.dueDate && task.dueDate < date);
  const dueToday = open.filter(task => task.dueDate === date);
  if (id === "workspace_summary") {
    const active = projects.filter(project => !project.archived);
    const done = tasks.length - open.length;
    return {
      actionId: id, ok: true,
      summary: `${plural(active.length, "active project")} · ${plural(open.length, "open task")} · ${overdue.length} overdue · ${dueToday.length} due today · ${tasks.length ? Math.round((done / tasks.length) * 100) : 0}% of all tasks done.`,
      result: { projects: active.length, openTasks: open.length, overdue: overdue.length, dueToday: dueToday.length },
    };
  }
  if (id === "task_report") {
    const byStatus = Object.fromEntries(["todo", "in_progress", "in_review", "done"].map(status => [status, tasks.filter(task => task.status === status).length]));
    const byPriority = Object.fromEntries(["Urgent", "High", "Medium", "Low", "None"].map(priority => [priority, open.filter(task => task.priority === priority).length]));
    return {
      actionId: id, ok: true,
      summary: `${plural(tasks.length, "task")}: ${byStatus.todo} to do, ${byStatus.in_progress} in progress, ${byStatus.in_review} in review, ${byStatus.done} done. ${overdue.length} overdue.`,
      result: { total: tasks.length, byStatus, openByPriority: byPriority, overdue: overdue.length },
    };
  }
  const report = projects.filter(project => !project.archived).map(project => {
    const mine = tasks.filter(task => task.projectId === project.id);
    const done = mine.filter(task => task.completed).length;
    return {
      id: project.id, name: project.name, status: project.status,
      progress: mine.length ? Math.round((done / mine.length) * 100) : 0,
      overdueTasks: mine.filter(task => !task.completed && task.dueDate && task.dueDate < date).length,
      dueDate: project.dueDate ? formatDate(project.dueDate) : null,
    };
  });
  return {
    actionId: id, ok: true,
    summary: report.length ? report.slice(0, 6).map(entry => `${entry.name}: ${entry.progress}%${entry.overdueTasks ? `, ${entry.overdueTasks} overdue` : ""}`).join(" · ") : "There are no active projects yet.",
    result: report,
  };
}

/* ------------------------------------------------------------------ */
/* Calendar and reminders                                              */
/* ------------------------------------------------------------------ */

/**
 * The Google Calendar routes are called inside this server as ordinary functions, carrying the
 * same sign-in the person used (cookie on the web, Bearer token on the desktop app).
 */
async function callCalendarRoute(ctx: Context, method: "GET" | "POST" | "PATCH" | "DELETE", eventId: string | null, search: string, body?: unknown): Promise<Row> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const cookie = ctx.request.headers.get("cookie");
  const authorization = ctx.request.headers.get("authorization");
  if (cookie) headers.Cookie = cookie;
  if (authorization) headers.Authorization = authorization;
  const url = `http://folio.internal/api/integrations/google/events${eventId ? `/${encodeURIComponent(eventId)}` : ""}${search}`;
  const forward = new Request(url, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  let response: Response;
  try {
    if (eventId) {
      const route = await import("@/app/api/integrations/google/events/[id]/route");
      const context = { params: Promise.resolve({ id: eventId }) };
      response = method === "PATCH" ? await route.PATCH(forward, context) : method === "DELETE" ? await route.DELETE(forward, context) : await route.GET(forward, context);
    } else {
      const route = await import("@/app/api/integrations/google/events/route");
      response = method === "POST" ? await route.POST(forward) : await route.GET(forward);
    }
  } catch (error) {
    throw plainFailure(error);
  }
  const data = (await response.json().catch(() => ({}))) as Row;
  if (!response.ok) throw new ActionExecutionError(String(data.error ?? "Google Calendar couldn’t do that just now."));
  return data;
}

async function runCalendarStep(ctx: Context, action: AIActionDefinition, params: Row): Promise<AIActionResult> {
  switch (action.id) {
    case "list_calendar_events": {
      const from = (params.from as string) ?? new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
      const to = (params.to as string) ?? new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
      const data = await callCalendarRoute(ctx, "GET", null, `?from=${from}&to=${to}`);
      if (data.connected === false) throw new ActionExecutionError("Google Calendar isn’t connected. Connect it in Settings → Integrations first.");
      const events = (Array.isArray(data.events) ? data.events : []) as Row[];
      return { actionId: action.id, ok: true, summary: `Found ${plural(events.length, "calendar event")}${events.length ? `: ${events.slice(0, 5).map(entry => quote(entry.title)).join(", ")}${events.length > 5 ? "…" : ""}` : ""}.`, result: { events: events.slice(0, 20) } };
    }
    case "create_calendar_event": {
      const data = await callCalendarRoute(ctx, "POST", null, "", params);
      return { actionId: action.id, ok: true, summary: `Created calendar event ${quote((data.event as Row | undefined)?.title ?? params.title)}.`, result: { id: (data.event as Row | undefined)?.id } };
    }
    case "update_calendar_event": {
      const data = await callCalendarRoute(ctx, "PATCH", String(params.eventId), "", without(params, "eventId"));
      return { actionId: action.id, ok: true, summary: `Updated calendar event ${quote((data.event as Row | undefined)?.title ?? "")}.`, result: { id: (data.event as Row | undefined)?.id } };
    }
    case "delete_calendar_event": {
      await callCalendarRoute(ctx, "DELETE", String(params.eventId), "");
      return { actionId: action.id, ok: true, summary: "Deleted the calendar event.", result: { deleted: true } };
    }
    default:
      throw new ActionExecutionError(`“${action.id}” is not something Folio AI can do yet.`);
  }
}

async function runReminderStep(ctx: Context, action: AIActionDefinition, params: Row): Promise<AIActionResult> {
  try {
    switch (action.id) {
      case "list_reminders": {
        const rows = await db.select().from(taskReminders).where(eq(taskReminders.userId, ctx.userId));
        const reminders = rows.map(rowToTaskReminder);
        return { actionId: action.id, ok: true, summary: `Found ${plural(reminders.length, "task reminder")}.`, result: reminders };
      }
      case "create_reminder":
      case "cancel_reminder": {
        const reminder = await upsertTaskReminder(ctx.userId, {
          taskId: String(params.taskId),
          enabled: params.enabled !== false,
          timing: typeof params.timing === "string" ? params.timing : "1h_before",
          dueTime: typeof params.dueTime === "string" ? params.dueTime : null,
          customLocal: typeof params.customLocal === "string" ? params.customLocal : null,
        });
        return { actionId: action.id, ok: true, summary: params.enabled === false ? "Reminder turned off." : "Reminder saved.", result: { id: reminder.id } };
      }
      case "delete_reminder": {
        await removeTaskReminder(ctx.userId, String(params.taskId));
        return { actionId: action.id, ok: true, summary: "Reminder removed.", result: { deleted: true } };
      }
      default:
        throw new ActionExecutionError(`“${action.id}” is not something Folio AI can do yet.`);
    }
  } catch (error) {
    // The reminder code words its own problems for people ("That task is not in your workspace.").
    if (error instanceof Error && /workspace|task/i.test(error.message) && !databaseOutage(error)) throw new ActionExecutionError(error.message);
    throw plainFailure(error);
  }
}

const CALENDAR_ACTIONS = new Set(["list_calendar_events", "create_calendar_event", "update_calendar_event", "delete_calendar_event"]);
const REMINDER_ACTIONS = new Set(["list_reminders", "create_reminder", "cancel_reminder", "delete_reminder"]);

export async function executeAIActions(
  user: User,
  actions: { id: string; params: Record<string, unknown> }[],
  request: Request,
): Promise<AIActionResult[]> {
  const results: AIActionResult[] = [];
  const ctx: Context = { userId: user.id, request, refs: new Map(), failedRefs: new Set(), lastByKind: {}, byIndex: new Map(), index: 0 };
  let changedDates = false;

  for (let index = 0; index < actions.length; index++) {
    const entry = actions[index];
    ctx.index = index;
    const action = ACTION_BY_ID[entry.id];
    if (!action) {
      results.push({ actionId: entry.id, ok: false, summary: `“${entry.id}” is not something Folio AI can do yet.`, error: "Unsupported action." });
      continue;
    }
    try {
      const params = resolveParams(ctx, entry.params);
      const result = CALENDAR_ACTIONS.has(action.id)
        ? await runCalendarStep(ctx, action, params)
        : REMINDER_ACTIONS.has(action.id)
          ? await runReminderStep(ctx, action, params)
          : await runStep(ctx, action, params);
      if (/task|milestone|project/.test(action.id)) changedDates = true;
      results.push(result);
    } catch (error) {
      failRef(ctx, entry.params.ref);
      const message = error instanceof ActionExecutionError ? error.message : plainFailure(error).message;
      results.push({ actionId: action.id, ok: false, summary: message, error: message });
    }
  }

  // Reminders are checked once, after the whole plan, instead of after every single change.
  if (changedDates) await processUserReminders(user.id).catch(() => {});
  return results;
}
