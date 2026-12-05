/**
 * What Folio AI knows about the person's workspace.
 *
 * Built fresh on the server for every reply, so it is always current (nothing is cached in the
 * browser) and the same on the web and the desktop app. It is plain text the model reads: today's
 * date and time in the person's timezone, every active project with its milestones and progress,
 * the open tasks (overdue first), recent wins, ideas, calendar events, and how busy each coming day is.
 *
 * `formatWorkspaceContext` is a pure function (easy to test); `buildWorkspaceContext` loads the data.
 */

export interface ContextProject { id: string; name: string; description: string; status: string; priority: string; category: string; startDate: string | null; dueDate: string | null; favorite: boolean; archived: boolean }
export interface ContextTask { id: string; title: string; projectId: string | null; milestoneId: string | null; status: string; completed: boolean; priority: string; startDate: string | null; dueDate: string | null; labels: string[]; estimateMinutes: number | null; completedAt: Date | string | null }
export interface ContextSubtask { id: string; taskId: string; title: string; completed: boolean }
export interface ContextMilestone { id: string; projectId: string; title: string; dueDate: string | null; completed: boolean }
export interface ContextIdea { id: string; title: string; status: string; category: string }
export interface ContextEvent { id: string; title: string; allDay: boolean; startAt: Date | string | null; endAt: Date | string | null; startDate: string | null; endDate: string | null }

export interface ContextInput {
  userName: string;
  now: Date;
  timezone: string;
  projects: ContextProject[];
  tasks: ContextTask[];
  subtasks: ContextSubtask[];
  milestones: ContextMilestone[];
  ideas: ContextIdea[];
  /** null when Google Calendar is not connected. */
  calendar: ContextEvent[] | null;
  defaultReminderTiming?: string;
}

export interface ContextLimits {
  tasks: number;
  doneTasks: number;
  ideas: number;
  subtasksPerTask: number;
  milestonesPerProject: number;
  events: number;
}

/** How much of the workspace to show, from everything down to a small overview. The first tier that fits is used. */
const TIERS: ContextLimits[] = [
  { tasks: 120, doneTasks: 12, ideas: 25, subtasksPerTask: 8, milestonesPerProject: 12, events: 25 },
  { tasks: 70, doneTasks: 8, ideas: 15, subtasksPerTask: 5, milestonesPerProject: 8, events: 15 },
  { tasks: 40, doneTasks: 5, ideas: 10, subtasksPerTask: 3, milestonesPerProject: 6, events: 10 },
  { tasks: 20, doneTasks: 3, ideas: 6, subtasksPerTask: 0, milestonesPerProject: 4, events: 6 },
];

export const WORKSPACE_CONTEXT_BUDGET_CHARACTERS = 28_000;

const PRIORITY_RANK: Record<string, number> = { Urgent: 0, High: 1, Medium: 2, Low: 3, None: 4 };
const quote = (text: string) => `“${text.replace(/\s+/g, " ").trim().slice(0, 120)}”`;

function zoned(now: Date, timezone: string) {
  const safe = (() => { try { new Intl.DateTimeFormat("en-US", { timeZone: timezone }); return timezone; } catch { return "UTC"; } })();
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: safe, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const part = (type: string) => parts.find(entry => entry.type === type)?.value ?? "";
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: safe, weekday: "long" }).format(now);
  const longDate = new Intl.DateTimeFormat("en-GB", { timeZone: safe, day: "numeric", month: "long", year: "numeric" }).format(now);
  return { timezone: safe, date: `${part("year")}-${part("month")}-${part("day")}`, time: `${part("hour")}:${part("minute")}`, weekday, longDate };
}

function addDays(date: string, days: number): string {
  const next = new Date(`${date}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}

function dayDiff(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
}

function relative(date: string, today: string): string {
  const diff = dayDiff(today, date);
  if (diff === 0) return "today";
  if (diff === 1) return "tomorrow";
  if (diff === -1) return "yesterday";
  if (diff < 0) return `${-diff} days overdue`;
  return `in ${diff} days`;
}

function instantText(value: Date | string | null, timezone: string): string {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const part = (type: string) => parts.find(entry => entry.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}`;
}

function render(input: ContextInput, limits: ContextLimits): string {
  const clock = zoned(input.now, input.timezone);
  const today = clock.date;
  const lines: string[] = [];

  const activeProjects = input.projects.filter(project => !project.archived);
  const archivedProjects = input.projects.filter(project => project.archived);
  const projectById = new Map(input.projects.map(project => [project.id, project]));
  const milestoneById = new Map(input.milestones.map(milestone => [milestone.id, milestone]));
  const subtasksByTask = new Map<string, ContextSubtask[]>();
  for (const step of input.subtasks) {
    const list = subtasksByTask.get(step.taskId) ?? [];
    list.push(step);
    subtasksByTask.set(step.taskId, list);
  }

  const open = input.tasks.filter(task => !task.completed);
  const overdue = open.filter(task => task.dueDate && task.dueDate < today);
  const dueToday = open.filter(task => task.dueDate === today);
  const weekAgo = addDays(today, -7);
  const doneRecently = input.tasks
    .filter(task => task.completed && task.completedAt && instantText(task.completedAt, clock.timezone).slice(0, 10) >= weekAgo)
    .sort((a, b) => instantText(b.completedAt, clock.timezone).localeCompare(instantText(a.completedAt, clock.timezone)));

  lines.push("## Today");
  lines.push(`${clock.weekday} ${clock.longDate} (${today}), ${clock.time} in the timezone ${clock.timezone}. Work out relative dates ("tomorrow", "Friday", "next week") from this.`);
  lines.push(`The person is ${input.userName || "the user"}.${input.defaultReminderTiming && input.defaultReminderTiming !== "none" ? ` Their default reminder for a task with a due date: ${input.defaultReminderTiming}.` : ""}`);
  lines.push(`Totals: ${activeProjects.length} active project${activeProjects.length === 1 ? "" : "s"}, ${open.length} open task${open.length === 1 ? "" : "s"} (${overdue.length} overdue, ${dueToday.length} due today), ${doneRecently.length} finished in the last 7 days, ${input.ideas.length} idea${input.ideas.length === 1 ? "" : "s"}.`);

  // How busy the coming days are, so new work is spread out instead of piled on one day.
  const load: string[] = [];
  for (let offset = 0; offset < 8; offset++) {
    const day = addDays(today, offset);
    const count = open.filter(task => task.dueDate === day).length;
    const minutes = open.filter(task => task.dueDate === day).reduce((sum, task) => sum + (task.estimateMinutes ?? 0), 0);
    const events = input.calendar?.filter(event => (event.allDay ? (event.startDate ?? "") <= day && day < (event.endDate ?? event.startDate ?? "") : instantText(event.startAt, clock.timezone).slice(0, 10) === day)).length ?? 0;
    if (count || events) load.push(`${day} (${offset === 0 ? "today" : new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short" }).format(new Date(`${day}T12:00:00Z`))}): ${count} task${count === 1 ? "" : "s"}${minutes ? ` ≈ ${Math.round(minutes / 6) / 10} h` : ""}${events ? `, ${events} calendar event${events === 1 ? "" : "s"}` : ""}`);
  }
  if (load.length) lines.push(`Workload by day: ${load.join("; ")}.`);

  lines.push("", "## Projects (id · name · details)");
  if (!activeProjects.length) lines.push("(none yet)");
  for (const project of activeProjects) {
    const mine = input.tasks.filter(task => task.projectId === project.id);
    const done = mine.filter(task => task.completed).length;
    const details = [
      `status ${project.status}`,
      `priority ${project.priority}`,
      project.dueDate ? `due ${project.dueDate} (${relative(project.dueDate, today)})` : "no due date",
      project.startDate ? `starts ${project.startDate}` : "",
      `${done}/${mine.length} tasks done`,
      project.category && project.category !== "Personal" ? `category ${project.category}` : "",
      project.favorite ? "starred" : "",
    ].filter(Boolean).join(" · ");
    lines.push(`- [${project.id}] ${quote(project.name)} — ${details}`);
    if (project.description) lines.push(`  about: ${project.description.replace(/\s+/g, " ").trim().slice(0, 200)}`);
    const ms = input.milestones.filter(milestone => milestone.projectId === project.id);
    if (ms.length && limits.milestonesPerProject > 0) {
      lines.push(`  milestones: ${ms.slice(0, limits.milestonesPerProject).map(milestone => `[${milestone.id}] ${quote(milestone.title)}${milestone.dueDate ? ` due ${milestone.dueDate}` : ""} (${milestone.completed ? "reached" : "open"})`).join(" | ")}${ms.length > limits.milestonesPerProject ? ` …and ${ms.length - limits.milestonesPerProject} more` : ""}`);
    }
  }
  if (archivedProjects.length) lines.push(`Archived: ${archivedProjects.slice(0, 10).map(project => `[${project.id}] ${quote(project.name)}`).join(", ")}${archivedProjects.length > 10 ? "…" : ""}`);

  lines.push("", "## Open tasks (id · title · details). Overdue first, then by due date");
  const bucket = (task: ContextTask) => (task.dueDate ? (task.dueDate < today ? 0 : task.dueDate === today ? 1 : task.dueDate <= addDays(today, 7) ? 2 : 3) : 4);
  const ordered = [...open].sort((a, b) =>
    bucket(a) - bucket(b)
    || (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999")
    || (PRIORITY_RANK[a.priority] ?? 5) - (PRIORITY_RANK[b.priority] ?? 5));
  if (!ordered.length) lines.push("(none)");
  for (const task of ordered.slice(0, limits.tasks)) {
    const project = task.projectId ? projectById.get(task.projectId) : null;
    const milestone = task.milestoneId ? milestoneById.get(task.milestoneId) : null;
    const steps = subtasksByTask.get(task.id) ?? [];
    const details = [
      project ? `project ${quote(project.name)}` : "no project",
      milestone ? `milestone ${quote(milestone.title)}` : "",
      `priority ${task.priority}`,
      `status ${task.status}`,
      task.dueDate ? `due ${task.dueDate} (${relative(task.dueDate, today)})` : "no due date",
      task.estimateMinutes ? `est ${task.estimateMinutes} min` : "",
      task.labels.length ? task.labels.map(label => `#${label}`).join(" ") : "",
      steps.length ? `sub-tasks ${steps.filter(step => step.completed).length}/${steps.length}` : "",
    ].filter(Boolean).join(" · ");
    lines.push(`- [${task.id}] ${quote(task.title)} — ${details}`);
    if (steps.length && limits.subtasksPerTask > 0) {
      lines.push(`  steps: ${steps.slice(0, limits.subtasksPerTask).map(step => `[${step.id}] ${step.completed ? "✓" : "○"} ${quote(step.title)}`).join(" | ")}${steps.length > limits.subtasksPerTask ? ` …and ${steps.length - limits.subtasksPerTask} more` : ""}`);
    }
  }
  if (ordered.length > limits.tasks) lines.push(`(${ordered.length - limits.tasks} more open tasks are not listed; use search_workspace to find one.)`);

  if (doneRecently.length && limits.doneTasks > 0) {
    lines.push("", "## Finished in the last 7 days");
    for (const task of doneRecently.slice(0, limits.doneTasks)) {
      const project = task.projectId ? projectById.get(task.projectId) : null;
      lines.push(`- [${task.id}] ${quote(task.title)}${project ? ` — ${quote(project.name)}` : ""}`);
    }
  }

  if (input.ideas.length && limits.ideas > 0) {
    lines.push("", "## Ideas");
    for (const idea of input.ideas.slice(0, limits.ideas)) lines.push(`- [${idea.id}] ${quote(idea.title)} — ${idea.status}${idea.category && idea.category !== "Personal" ? ` · ${idea.category}` : ""}`);
    if (input.ideas.length > limits.ideas) lines.push(`(${input.ideas.length - limits.ideas} more ideas not listed.)`);
  }

  lines.push("", "## Calendar (next 7 days)");
  if (input.calendar === null) lines.push("Google Calendar is not connected, so calendar actions will fail; say so if the person asks for them.");
  else {
    const upcoming = input.calendar.slice(0, limits.events);
    if (!upcoming.length) lines.push("(no events)");
    for (const event of upcoming) {
      const when = event.allDay ? `${event.startDate} (all day)` : `${instantText(event.startAt, clock.timezone)} → ${instantText(event.endAt, clock.timezone).slice(11)}`;
      lines.push(`- [${event.id}] ${quote(event.title)} — ${when}`);
    }
  }

  const labels = new Map<string, number>();
  for (const task of input.tasks) for (const label of task.labels) labels.set(label, (labels.get(label) ?? 0) + 1);
  if (labels.size) lines.push("", `Labels already in use: ${[...labels.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([label]) => `#${label}`).join(" ")}`);
  const categories = [...new Set(activeProjects.map(project => project.category).filter(Boolean))];
  if (categories.length) lines.push(`Project categories in use: ${categories.slice(0, 12).join(", ")}`);
  return lines.join("\n");
}

/** The workspace as text for the model. Shrinks step by step until it fits `budget` characters. */
export function formatWorkspaceContext(input: ContextInput, budget = WORKSPACE_CONTEXT_BUDGET_CHARACTERS): string {
  let text = "";
  for (const tier of TIERS) {
    text = render(input, tier);
    if (text.length <= budget) return text;
  }
  return `${text.slice(0, Math.max(0, budget - 40))}\n(…the rest of the workspace is not shown.)`;
}

/** Loads the person's workspace and writes it up. Never throws: if something cannot be read, that part is left out. */
export async function buildWorkspaceContext(user: { id: string; name: string }, budget = WORKSPACE_CONTEXT_BUDGET_CHARACTERS): Promise<string> {
  const [{ loadWorkspaceData }, { getOrCreatePreferences }] = await Promise.all([
    import("@/lib/workspace-service"),
    import("@/lib/reminder-processor"),
  ]);
  const workspace = await loadWorkspaceData(user.id);
  const now = new Date();
  const timezone = workspace.timezone || "UTC";
  const today = zoned(now, timezone).date;

  let calendar: ContextEvent[] | null = null;
  try {
    const { loadAccount, readEvents } = await import("@/lib/calendar-sync");
    if (await loadAccount(user.id)) calendar = (await readEvents(user.id, today, addDays(today, 7))) as unknown as ContextEvent[];
  } catch {
    calendar = null;
  }
  let defaultReminderTiming: string | undefined;
  try {
    defaultReminderTiming = (await getOrCreatePreferences(user.id)).defaultReminderTiming;
  } catch {
    defaultReminderTiming = undefined;
  }

  return formatWorkspaceContext({
    userName: (user.name || "").trim().split(/\s+/)[0] ?? "",
    now,
    timezone,
    projects: workspace.projects as unknown as ContextProject[],
    tasks: workspace.tasks as unknown as ContextTask[],
    subtasks: workspace.subtasks as unknown as ContextSubtask[],
    milestones: workspace.milestones as unknown as ContextMilestone[],
    ideas: workspace.ideas as unknown as ContextIdea[],
    calendar,
    defaultReminderTiming,
  }, budget);
}
