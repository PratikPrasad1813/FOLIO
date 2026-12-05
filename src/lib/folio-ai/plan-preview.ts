/**
 * Turns a validated action plan into something a person can read before approving it:
 * a project with its milestones and tasks, dates and priorities, instead of a list of raw parameters.
 *
 * Pure and free of React, so it can be tested on its own. It never changes the plan; it only describes it.
 */
import { ACTION_BY_ID } from "./actions";

export type PlanActionLike = { id: string; params: Record<string, unknown> };

export interface PreviewLine {
  text: string;
  chips: string[];
  /** A second, quieter line (a description or a list of sub-tasks). */
  note?: string;
}

export interface PreviewStep {
  key: string;
  kind: "project" | "milestones" | "tasks" | "subtasks" | "other";
  heading: string;
  lines: PreviewLine[];
  /** True when the step adds to a project that this same plan creates, so it is drawn inside that project. */
  nested: boolean;
  /** True for steps that remove something. */
  destructive: boolean;
}

export interface PlanCounts {
  projects: number;
  milestones: number;
  tasks: number;
  subtasks: number;
  other: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === "object" && !Array.isArray(value));
const text = (value: unknown, max = 90): string => {
  const raw = typeof value === "string" || typeof value === "number" ? String(value).replace(/\s+/g, " ").trim() : "";
  return raw.length > max ? `${raw.slice(0, max - 1).trimEnd()}…` : raw;
};

/** "Thu 10 Dec" from "2026-12-10". Anything that is not a plain date is shown as written. */
export function formatPlanDate(value: unknown): string {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}/.test(raw)) return text(value, 30);
  const date = new Date(`${raw.slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return raw;
  return new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(date);
}

function formatEstimate(value: unknown): string {
  const minutes = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(minutes) || minutes <= 0) return "";
  if (minutes < 60) return `${Math.round(minutes)} min`;
  const hours = Math.round((minutes / 60) * 10) / 10;
  return `${hours} h`;
}

const refKey = (value: string) => value.replace(/^\$/, "").replace(/\.id$/, "").toLowerCase();

/** How many of each thing the plan makes, for the card's one-line summary. */
export function countPlan(actions: PlanActionLike[]): PlanCounts {
  const counts: PlanCounts = { projects: 0, milestones: 0, tasks: 0, subtasks: 0, other: 0 };
  const subtasksIn = (list: unknown) => (Array.isArray(list) ? list.reduce((sum: number, item) => sum + (isRecord(item) && Array.isArray(item.subtasks) ? item.subtasks.length : 0), 0) : 0);
  for (const { id, params } of actions) {
    if (id === "create_project" || id === "convert_idea") counts.projects++;
    else if (id === "create_milestone") counts.milestones++;
    else if (id === "create_milestones") counts.milestones += Array.isArray(params.milestones) ? params.milestones.length : 0;
    else if (id === "create_task") { counts.tasks++; counts.subtasks += Array.isArray(params.subtasks) ? params.subtasks.length : 0; }
    else if (id === "create_tasks") { counts.tasks += Array.isArray(params.tasks) ? params.tasks.length : 0; counts.subtasks += subtasksIn(params.tasks); }
    else if (id === "create_subtasks") counts.subtasks += Array.isArray(params.titles) ? params.titles.length : 0;
    else counts.other++;
  }
  return counts;
}

export function summarisePlan(actions: PlanActionLike[]): string {
  const counts = countPlan(actions);
  const parts: string[] = [];
  const add = (count: number, one: string, many: string) => { if (count) parts.push(`${count} ${count === 1 ? one : many}`); };
  add(counts.projects, "project", "projects");
  add(counts.milestones, "milestone", "milestones");
  add(counts.tasks, "task", "tasks");
  add(counts.subtasks, "sub-task", "sub-tasks");
  add(counts.other, "other change", "other changes");
  return parts.join(" · ") || `${actions.length} step${actions.length === 1 ? "" : "s"}`;
}

/** Describes every step of a plan. `names` maps ids of existing items to their names, so "update task" reads as the task's title. */
export function describePlan(actions: PlanActionLike[], names: ReadonlyMap<string, string> = new Map()): PreviewStep[] {
  const refNames = new Map<string, string>();
  const projectRefs = new Set<string>();
  let lastProject = "";

  const nameOf = (value: unknown): string => {
    if (typeof value !== "string" || !value) return "";
    if (value.startsWith("$")) {
      const key = refKey(value);
      if (key === "last_project" || key === "create_project") return lastProject || "the new project";
      return refNames.get(key) ?? "the new item";
    }
    return names.get(value) ?? "an item that is no longer in your workspace";
  };
  const inNewProject = (value: unknown): boolean => {
    if (typeof value !== "string" || !value.startsWith("$")) return false;
    const key = refKey(value);
    return projectRefs.has(key) || key === "last_project" || key === "create_project";
  };

  const steps: PreviewStep[] = [];
  actions.forEach((action, index) => {
    const definition = ACTION_BY_ID[action.id];
    const params = action.params ?? {};
    const destructive = definition ? definition.confirmation === "destructive" : false;
    const base = { key: `${action.id}-${index}`, destructive };

    const taskLine = (raw: unknown): PreviewLine => {
      const task = isRecord(raw) ? raw : {};
      const chips: string[] = [];
      if (task.priority && task.priority !== "None") chips.push(String(task.priority));
      if (task.dueDate) chips.push(`due ${formatPlanDate(task.dueDate)}`);
      const estimate = formatEstimate(task.estimateMinutes);
      if (estimate) chips.push(estimate);
      if (task.milestoneId) chips.push(`milestone: ${nameOf(task.milestoneId)}`);
      if (Array.isArray(task.labels)) for (const label of task.labels.slice(0, 3)) chips.push(`#${text(label, 20)}`);
      if (isRecord(task.reminder) && task.reminder.enabled) chips.push("reminder");
      const steps = Array.isArray(task.subtasks) ? task.subtasks.map(step => text(step, 60)).filter(Boolean) : [];
      const note = steps.length ? `${steps.length} sub-task${steps.length === 1 ? "" : "s"}: ${steps.slice(0, 4).join(" · ")}${steps.length > 4 ? ` · and ${steps.length - 4} more` : ""}` : text(task.description, 140) || undefined;
      const title = text(task.title, 120) || "Untitled task";
      if (typeof task.ref === "string" && task.ref) refNames.set(refKey(task.ref), title);
      return { text: title, chips, note };
    };

    const milestoneLine = (raw: unknown): PreviewLine => {
      const milestone = isRecord(raw) ? raw : {};
      const title = text(milestone.title, 120) || "Untitled milestone";
      if (typeof milestone.ref === "string" && milestone.ref) refNames.set(refKey(milestone.ref), title);
      return { text: title, chips: milestone.dueDate ? [`due ${formatPlanDate(milestone.dueDate)}`] : [], note: text(milestone.description, 140) || undefined };
    };

    switch (action.id) {
      case "create_project": {
        const name = text(params.name, 100) || "Untitled project";
        lastProject = name;
        if (typeof params.ref === "string" && params.ref) { refNames.set(refKey(params.ref), name); projectRefs.add(refKey(params.ref)); }
        const chips: string[] = [];
        if (params.priority) chips.push(`${String(params.priority)} priority`);
        if (params.startDate) chips.push(`starts ${formatPlanDate(params.startDate)}`);
        if (params.dueDate) chips.push(`due ${formatPlanDate(params.dueDate)}`);
        steps.push({ ...base, kind: "project", heading: "New project", nested: false, lines: [{ text: name, chips, note: text(params.description, 200) || undefined }] });
        break;
      }
      case "create_milestone":
        steps.push({ ...base, kind: "milestones", heading: "Milestone", nested: inNewProject(params.projectId), lines: [milestoneLine(params)] });
        break;
      case "create_milestones": {
        const list = Array.isArray(params.milestones) ? params.milestones : [];
        steps.push({ ...base, kind: "milestones", heading: `Milestones (${list.length})`, nested: inNewProject(params.projectId), lines: list.map(milestoneLine) });
        break;
      }
      case "create_task":
        steps.push({ ...base, kind: "tasks", heading: "Task", nested: inNewProject(params.projectId), lines: [taskLine(params)] });
        break;
      case "create_tasks": {
        const list = Array.isArray(params.tasks) ? params.tasks : [];
        steps.push({ ...base, kind: "tasks", heading: `Tasks (${list.length})`, nested: inNewProject(params.projectId), lines: list.map(taskLine) });
        break;
      }
      case "create_subtasks": {
        const titles = Array.isArray(params.titles) ? params.titles.map(item => text(item, 80)).filter(Boolean) : [];
        steps.push({ ...base, kind: "subtasks", heading: `Sub-tasks for “${nameOf(params.taskId)}”`, nested: false, lines: titles.map(title => ({ text: title, chips: [] })) });
        break;
      }
      default: {
        const label = definition?.label ?? action.id;
        const isTaskEdit = action.id === "update_task" || action.id === "update_tasks";
        const targets: string[] = [];
        const chips: string[] = [];
        for (const [key, value] of Object.entries(params)) {
          if (value === undefined || value === null || value === "" || key === "ref") continue;
          if (key !== "calendarId" && /Ids$/.test(key) && Array.isArray(value)) {
            const shown = value.slice(0, 3).map(nameOf).filter(Boolean);
            targets.push(`${value.length} item${value.length === 1 ? "" : "s"}: ${shown.join("; ")}${value.length > 3 ? "…" : ""}`);
            continue;
          }
          if (key !== "calendarId" && /Id$/.test(key) && typeof value === "string") {
            if (isTaskEdit && (key === "projectId" || key === "milestoneId")) { chips.push(`${key === "projectId" ? "project" : "milestone"} → ${nameOf(value)}`); continue; }
            targets.push(nameOf(value));
            continue;
          }
          const fieldLabel = definition?.fields[key]?.label ?? key;
          if (typeof value === "boolean") { chips.push(value ? fieldLabel : `not ${fieldLabel.toLowerCase()}`); continue; }
          if (Array.isArray(value)) { chips.push(`${fieldLabel}: ${value.map(item => text(item, 24)).join(", ")}`); continue; }
          if (isRecord(value)) continue;
          chips.push(/date$/i.test(key) || key === "from" || key === "to" ? `${fieldLabel}: ${formatPlanDate(value)}` : `${fieldLabel}: ${text(value, 50)}`);
        }
        steps.push({ ...base, kind: "other", heading: label, nested: false, lines: [{ text: targets.filter(Boolean).join(" · "), chips: chips.slice(0, 6) }] });
      }
    }
  });
  return steps;
}
