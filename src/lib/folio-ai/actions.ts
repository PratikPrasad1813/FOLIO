import {
  COLORS,
  IDEA_STATUSES,
  PRIORITIES,
  PROJECT_STATUSES,
  TASK_PRIORITIES,
  TASK_STATUSES,
  type Color,
  type TaskPriority,
  type TaskStatus,
} from "@/lib/types";
import { REMINDER_TIMINGS, type ReminderTiming } from "@/lib/notifications";

export type ActionConfirmation = "none" | "destructive" | "bulk";

export interface ActionParamField {
  type: "string" | "boolean" | "date" | "datetime" | "number" | "text" | "list" | "items";
  label: string;
  required?: boolean;
  options?: string[];
  /** One short hint for the AI (and the docs): what goes here. */
  hint?: string;
}

export interface AIActionDefinition {
  id: string;
  label: string;
  description: string;
  confirmation: ActionConfirmation;
  fields: Record<string, ActionParamField>;
  validate(input: unknown): Record<string, unknown>;
}

class ActionValidationError extends Error {}

/** The most steps one plan may hold. Bulk actions (create_tasks, create_milestones) keep big plans short. */
export const MAX_PLAN_ACTIONS = 60;
export const MAX_BULK_TASKS = 40;
export const MAX_BULK_MILESTONES = 20;
export const MAX_SUBTASKS = 20;

const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === "object" && !Array.isArray(value));

/**
 * Reads a text value. Titles are one line; descriptions and notes may have several.
 * Text that is a little too long is shortened instead of throwing the whole plan away.
 */
const str = (input: Record<string, unknown>, key: string, max = 500, required = false, multiline = false): string => {
  const value = input[key];
  if (value === undefined || value === null) {
    if (required) throw new ActionValidationError(`“${key}” is required.`);
    return "";
  }
  if (typeof value !== "string" && typeof value !== "number") throw new ActionValidationError(`“${key}” must be text.`);
  let text = String(value).replace(/\r\n?/g, "\n");
  text = text.replace(multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g : /[\u0000-\u001f]+/g, " ").trim();
  if (!text) {
    if (required) throw new ActionValidationError(`“${key}” is required.`);
    return "";
  }
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
};
const bool = (input: Record<string, unknown>, key: string, fallback = false): boolean => {
  const value = input[key];
  if (value === undefined || value === null) return fallback;
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new ActionValidationError(`“${key}” must be true or false.`);
};
const day = (value: unknown, key: string): string | null => {
  if (value === undefined || value === null || value === "") return null;
  // A date-and-time ("2026-12-04T09:00") is accepted; only the day is kept.
  const text = typeof value === "string" ? value.trim().slice(0, 10) : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || !Number.isFinite(Date.parse(text)) || new Date(text).toISOString().slice(0, 10) !== text) {
    throw new ActionValidationError(`“${key}” must be a real date written as YYYY-MM-DD.`);
  }
  return text;
};
const clock = (value: unknown, key: string): string | null => {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value.trim())) throw new ActionValidationError(`“${key}” must be a time written as HH:MM (24 hour).`);
  return value.trim();
};

/**
 * A reference to something an earlier step of the same plan creates: `$name`, where `name` is the
 * "ref" that step was given. (`$last_project`, `$last_task` and `$0`-style references are also read.)
 */
export const PLAN_REF_REGEX = /^\$[A-Za-z0-9_-]{1,40}(?:\.id)?$/;
export const DEPENDENT_REF_REGEX = PLAN_REF_REGEX;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const identifier = (value: unknown, key: string): string => {
  if (typeof value !== "string") throw new ActionValidationError(`“${key}” must be the id of an item in Folio (or a $ref to one created earlier in this plan).`);
  const text = value.trim();
  if (!UUID_REGEX.test(text) && !PLAN_REF_REGEX.test(text)) {
    throw new ActionValidationError(`“${key}” (“${text.slice(0, 60)}”) is not an id from the workspace snapshot. Use an id exactly as it is listed, or a $ref to something this plan creates.`);
  }
  return text;
};
const uuid = (input: Record<string, unknown>, key: string, required = true): string => {
  const value = input[key];
  if (value === undefined || value === null || value === "") {
    if (required) throw new ActionValidationError(`“${key}” is required.`);
    return "";
  }
  return identifier(value, key);
};
/** The name an item is given so later steps can point at it ("ref"). */
const refName = (input: Record<string, unknown>): string | undefined => {
  const value = input.ref;
  if (value === undefined || value === null || value === "") return undefined;
  const name = typeof value === "string" ? value.trim().replace(/^\$/, "") : "";
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(name)) throw new ActionValidationError("“ref” must be a short name using letters, numbers, - or _.");
  return name;
};

const normalise = (value: string) => value.trim().toLowerCase().replace(/[\s-]+/g, "_");
const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T, key: string): T => {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value !== "string") throw new ActionValidationError(`“${key}” has an invalid value. Use one of: ${allowed.join(", ")}.`);
  const exact = allowed.find(option => option === value);
  if (exact) return exact;
  // “high”, “In Progress” and “in-progress” all mean the same thing.
  const loose = allowed.find(option => normalise(option) === normalise(value));
  if (loose) return loose;
  throw new ActionValidationError(`“${key}” has an invalid value (“${String(value).slice(0, 40)}”). Use one of: ${allowed.join(", ")}.`);
};
const labelList = (value: unknown): string[] => {
  if (value === undefined || value === null) return [];
  const raw = typeof value === "string" ? value.split(",") : value;
  if (!Array.isArray(raw) || raw.some(item => typeof item !== "string")) throw new ActionValidationError("Labels must be a list of short text values.");
  return [...new Set((raw as string[]).map(item => item.trim().replace(/^#+/, "").replace(/\s+/g, "-").slice(0, 24)).filter(Boolean))].slice(0, 8);
};
const estimate = (value: unknown): number | null => {
  if (value === undefined || value === null || value === "") return null;
  const minutes = typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value) : value;
  if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 1 || minutes > 43_200) throw new ActionValidationError("“estimateMinutes” must be a whole number of minutes (1–43200).");
  return minutes;
};
const stringList = (value: unknown, key: string): string[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some(item => typeof item !== "string")) throw new ActionValidationError(`“${key}” must be a list of text values.`);
  return value as string[];
};
const dateRange = (input: Record<string, unknown>, keyFrom: string, keyTo: string) => {
  const from = day(input[keyFrom], keyFrom);
  const to = day(input[keyTo], keyTo);
  if (from && to && from > to) throw new ActionValidationError(`“${keyFrom}” must be on or before “${keyTo}”.`);
  return { from, to };
};
/** A checklist for a task: a list of short steps (plain text, or objects with a title). */
const checklist = (value: unknown, key: string): string[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new ActionValidationError(`“${key}” must be a list of short steps.`);
  const steps = value
    .map(item => (typeof item === "string" ? item : isObject(item) && typeof item.title === "string" ? item.title : ""))
    .map(item => str({ item }, "item", 200))
    .filter(Boolean);
  if (steps.length > MAX_SUBTASKS) throw new ActionValidationError(`“${key}” can hold up to ${MAX_SUBTASKS} steps.`);
  return steps;
};

function workspaceAction(id: string, label: string, description: string, confirmation: ActionConfirmation, fields: Record<string, ActionParamField>, validate: (input: unknown) => Record<string, unknown>): AIActionDefinition {
  return { id, label, description, confirmation, fields, validate };
}

const REF_FIELD: ActionParamField = { type: "string", label: "Ref", hint: "a short name so later steps in this plan can point at the new item as $name" };

function validateTaskInput(input: unknown) {
  const value = isObject(input) ? input : {};
  const startDate = day(value.startDate, "startDate");
  const dueDate = day(value.dueDate, "dueDate");
  if (startDate && dueDate && startDate > dueDate) throw new ActionValidationError("A task’s start date must be on or before its due date.");
  const reminderEnabled = bool(value, "reminderEnabled");
  return {
    ref: refName(value),
    title: str(value, "title", 200, true),
    description: str(value, "description", 4000, false, true),
    notes: str(value, "notes", 8000, false, true),
    projectId: value.projectId ? uuid(value, "projectId") : null,
    milestoneId: value.milestoneId ? uuid(value, "milestoneId") : null,
    status: oneOf(value.status, TASK_STATUSES, "todo", "status") as TaskStatus,
    priority: oneOf(value.priority, TASK_PRIORITIES, "Medium", "priority") as TaskPriority,
    dueDate,
    startDate,
    labels: labelList(value.labels),
    estimateMinutes: estimate(value.estimateMinutes),
    subtasks: checklist(value.subtasks, "subtasks"),
    reminder: reminderEnabled
      ? {
          enabled: true,
          timing: oneOf(value.reminderTiming, REMINDER_TIMINGS, "1h_before", "reminderTiming") as ReminderTiming,
          dueTime: clock(value.dueTime, "dueTime"),
          customLocal: typeof value.customLocal === "string" ? value.customLocal : null,
        }
      : { enabled: false, timing: "1h_before" as const, dueTime: null, customLocal: null },
  };
}

const TASK_ITEM_HINT = "each task: title*, description, notes, milestoneId ($ref or id), status, priority, dueDate, startDate, labels[], estimateMinutes, subtasks[] (short step titles), reminderEnabled, reminderTiming, dueTime, ref";

export const FOLIO_AI_ACTIONS: readonly AIActionDefinition[] = [
  /* Projects */
  workspaceAction("create_project", "Create project", "Create a new project in the workspace.", "none", {
    ref: REF_FIELD,
    name: { type: "string", label: "Project name", required: true },
    description: { type: "text", label: "Description" },
    status: { type: "string", label: "Status", options: PROJECT_STATUSES },
    priority: { type: "string", label: "Priority", options: PRIORITIES },
    category: { type: "string", label: "Category" },
    startDate: { type: "date", label: "Start date" },
    dueDate: { type: "date", label: "Due date" },
    color: { type: "string", label: "Color", options: COLORS },
    favorite: { type: "boolean", label: "Favorite" },
  }, (input) => {
    const value = isObject(input) ? input : {};
    const startDate = day(value.startDate, "startDate");
    const dueDate = day(value.dueDate, "dueDate");
    if (startDate && dueDate && startDate > dueDate) throw new ActionValidationError("A project’s start date must be on or before its due date.");
    return {
      ref: refName(value),
      name: str(value, "name", 100, true),
      description: str(value, "description", 4000, false, true),
      status: oneOf(value.status, PROJECT_STATUSES, "Planning", "status"),
      priority: oneOf(value.priority, PRIORITIES, "Medium", "priority"),
      category: str(value, "category", 50) || "Personal",
      startDate,
      dueDate,
      color: oneOf(value.color, COLORS, "violet", "color") as Color,
      favorite: bool(value, "favorite"),
    };
  }),

  workspaceAction("update_project", "Update project", "Edit a project’s name, description, status, priority, category, dates or star.", "none", {
    projectId: { type: "string", label: "Project ID", required: true },
    name: { type: "string", label: "Project name" },
    description: { type: "text", label: "Description" },
    status: { type: "string", label: "Status", options: PROJECT_STATUSES },
    priority: { type: "string", label: "Priority", options: PRIORITIES },
    category: { type: "string", label: "Category" },
    startDate: { type: "date", label: "Start date" },
    dueDate: { type: "date", label: "Due date" },
    favorite: { type: "boolean", label: "Favorite" },
  }, (input) => {
    const value = isObject(input) ? input : {};
    const result: Record<string, unknown> = { projectId: uuid(value, "projectId") };
    if ("name" in value) result.name = str(value, "name", 100, true);
    if ("description" in value) result.description = str(value, "description", 4000, false, true);
    if ("status" in value) result.status = oneOf(value.status, PROJECT_STATUSES, "Planning", "status");
    if ("priority" in value) result.priority = oneOf(value.priority, PRIORITIES, "Medium", "priority");
    if ("category" in value) result.category = str(value, "category", 50);
    if ("startDate" in value) result.startDate = day(value.startDate, "startDate");
    if ("dueDate" in value) result.dueDate = day(value.dueDate, "dueDate");
    if ("favorite" in value) result.favorite = bool(value, "favorite");
    const start = ("startDate" in value ? result.startDate : null) as string | null;
    const due = ("dueDate" in value ? result.dueDate : null) as string | null;
    if (start && due && start > due) throw new ActionValidationError("A project’s start date must be on or before its due date.");
    return result;
  }),

  workspaceAction("archive_project", "Archive project", "Archive a project. Its tasks stay in My tasks.", "none", {
    projectId: { type: "string", label: "Project ID", required: true },
  }, (input) => ({ projectId: uuid(isObject(input) ? input : {}, "projectId"), archived: true })),
  workspaceAction("restore_project", "Restore project", "Restore an archived project.", "none", {
    projectId: { type: "string", label: "Project ID", required: true },
  }, (input) => ({ projectId: uuid(isObject(input) ? input : {}, "projectId"), archived: false })),
  workspaceAction("delete_project", "Delete project", "Permanently delete a project and its milestones. Its tasks are kept as personal tasks.", "destructive", {
    projectId: { type: "string", label: "Project ID", required: true },
  }, (input) => ({ projectId: uuid(isObject(input) ? input : {}, "projectId") })),

  /* Milestones */
  workspaceAction("create_milestone", "Add milestone", "Add one milestone (a checkpoint with a date) to a project.", "none", {
    ref: REF_FIELD,
    projectId: { type: "string", label: "Project ID", required: true },
    title: { type: "string", label: "Milestone title", required: true },
    description: { type: "text", label: "Description" },
    dueDate: { type: "date", label: "Due date" },
  }, (input) => {
    const value = isObject(input) ? input : {};
    return {
      ref: refName(value),
      projectId: uuid(value, "projectId"),
      title: str(value, "title", 120, true),
      description: str(value, "description", 2000, false, true),
      dueDate: day(value.dueDate, "dueDate"),
    };
  }),
  workspaceAction("create_milestones", "Add milestones", "Add several milestones to one project, in order.", "none", {
    projectId: { type: "string", label: "Project ID", required: true },
    milestones: { type: "items", label: "Milestones", required: true, hint: `1–${MAX_BULK_MILESTONES} items; each: title*, description, dueDate, ref` },
  }, (input) => {
    const value = isObject(input) ? input : {};
    const raw = value.milestones;
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_BULK_MILESTONES) throw new ActionValidationError(`Provide a list of 1–${MAX_BULK_MILESTONES} milestones.`);
    const projectId = uuid(value, "projectId");
    return {
      projectId,
      milestones: raw.map((item, index) => {
        const entry = isObject(item) ? item : {};
        try {
          return { ref: refName(entry), title: str(entry, "title", 120, true), description: str(entry, "description", 2000, false, true), dueDate: day(entry.dueDate, "dueDate") };
        } catch (error) {
          throw new ActionValidationError(`Milestone ${index + 1}: ${error instanceof Error ? error.message : "is not valid."}`);
        }
      }),
    };
  }),
  workspaceAction("update_milestone", "Update milestone", "Rename a milestone, change its date or description, or mark it reached or open again.", "none", {
    milestoneId: { type: "string", label: "Milestone ID", required: true },
    title: { type: "string", label: "Milestone title" },
    description: { type: "text", label: "Description" },
    dueDate: { type: "date", label: "Due date" },
    completed: { type: "boolean", label: "Reached" },
  }, (input) => {
    const value = isObject(input) ? input : {};
    const result: Record<string, unknown> = { milestoneId: uuid(value, "milestoneId") };
    if ("title" in value) result.title = str(value, "title", 120, true);
    if ("description" in value) result.description = str(value, "description", 2000, false, true);
    if ("dueDate" in value) result.dueDate = day(value.dueDate, "dueDate");
    if ("completed" in value) result.completed = bool(value, "completed");
    return result;
  }),
  workspaceAction("complete_milestone", "Reach milestone", "Mark a milestone as reached.", "none", {
    milestoneId: { type: "string", label: "Milestone ID", required: true },
  }, (input) => ({ milestoneId: uuid(isObject(input) ? input : {}, "milestoneId"), completed: true })),
  workspaceAction("delete_milestone", "Remove milestone", "Remove a milestone. Its tasks stay in the project.", "destructive", {
    milestoneId: { type: "string", label: "Milestone ID", required: true },
  }, (input) => ({ milestoneId: uuid(isObject(input) ? input : {}, "milestoneId") })),

  /* Tasks */
  workspaceAction("create_task", "Create task", "Create one task, optionally in a project and milestone, with dates, priority, labels, sub-tasks and a reminder.", "none", {
    ref: REF_FIELD,
    title: { type: "string", label: "Task title", required: true },
    description: { type: "text", label: "Description" },
    notes: { type: "text", label: "Notes" },
    projectId: { type: "string", label: "Project ID" },
    milestoneId: { type: "string", label: "Milestone ID" },
    status: { type: "string", label: "Status", options: TASK_STATUSES },
    priority: { type: "string", label: "Priority", options: TASK_PRIORITIES },
    dueDate: { type: "date", label: "Due date" },
    startDate: { type: "date", label: "Start date" },
    labels: { type: "list", label: "Labels" },
    estimateMinutes: { type: "number", label: "Estimate (minutes)" },
    subtasks: { type: "list", label: "Sub-tasks", hint: `up to ${MAX_SUBTASKS} short checklist steps` },
    reminderEnabled: { type: "boolean", label: "Enable reminder" },
    reminderTiming: { type: "string", label: "Reminder timing", options: REMINDER_TIMINGS },
    dueTime: { type: "string", label: "Due time (HH:MM)" },
  }, validateTaskInput),
  workspaceAction("create_tasks", "Create tasks", "Create several tasks at once. Each can have its own milestone, dates, priority, sub-tasks and reminder.", "none", {
    projectId: { type: "string", label: "Project ID", hint: "default project for every task that has none of its own" },
    tasks: { type: "items", label: "Tasks", required: true, hint: `1–${MAX_BULK_TASKS} items; ${TASK_ITEM_HINT}` },
  }, (input) => {
    const value = isObject(input) ? input : {};
    const raw = value.tasks;
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_BULK_TASKS) throw new ActionValidationError(`Provide a list of 1–${MAX_BULK_TASKS} tasks.`);
    const projectId = value.projectId ? uuid(value, "projectId") : null;
    return {
      projectId,
      tasks: raw.map((item, index) => {
        try {
          return validateTaskInput(item);
        } catch (error) {
          throw new ActionValidationError(`Task ${index + 1}: ${error instanceof Error ? error.message : "is not valid."}`);
        }
      }),
    };
  }),
  workspaceAction("update_task", "Update task", "Edit a task’s title, status, priority, dates, project, milestone, labels, estimate or notes.", "none", {
    taskId: { type: "string", label: "Task ID", required: true },
    title: { type: "string", label: "Task title" },
    description: { type: "text", label: "Description" },
    notes: { type: "text", label: "Notes" },
    status: { type: "string", label: "Status", options: TASK_STATUSES },
    priority: { type: "string", label: "Priority", options: TASK_PRIORITIES },
    projectId: { type: "string", label: "Project ID" },
    milestoneId: { type: "string", label: "Milestone ID" },
    dueDate: { type: "date", label: "Due date" },
    startDate: { type: "date", label: "Start date" },
    labels: { type: "list", label: "Labels" },
    estimateMinutes: { type: "number", label: "Estimate (minutes)" },
  }, (input) => {
    const value = isObject(input) ? input : {};
    const result: Record<string, unknown> = { taskId: uuid(value, "taskId") };
    if ("title" in value) result.title = str(value, "title", 200, true);
    if ("description" in value) result.description = str(value, "description", 4000, false, true);
    if ("notes" in value) result.notes = str(value, "notes", 8000, false, true);
    if ("status" in value) result.status = oneOf(value.status, TASK_STATUSES, "todo", "status") as TaskStatus;
    if ("priority" in value) result.priority = oneOf(value.priority, TASK_PRIORITIES, "Medium", "priority") as TaskPriority;
    if ("projectId" in value) result.projectId = value.projectId ? uuid(value, "projectId") : null;
    if ("milestoneId" in value) result.milestoneId = value.milestoneId ? uuid(value, "milestoneId") : null;
    if ("dueDate" in value) result.dueDate = day(value.dueDate, "dueDate");
    if ("startDate" in value) result.startDate = day(value.startDate, "startDate");
    if ("labels" in value) result.labels = labelList(value.labels);
    if ("estimateMinutes" in value) result.estimateMinutes = estimate(value.estimateMinutes);
    return result;
  }),
  workspaceAction("update_tasks", "Update several tasks", "Change the status, priority, due date or project of many tasks at once.", "none", {
    taskIds: { type: "list", label: "Task IDs", required: true },
    status: { type: "string", label: "Status", options: TASK_STATUSES },
    priority: { type: "string", label: "Priority", options: TASK_PRIORITIES },
    dueDate: { type: "date", label: "Due date" },
    projectId: { type: "string", label: "Project ID" },
  }, (input) => {
    const value = isObject(input) ? input : {};
    const ids = stringList(value.taskIds, "taskIds").map(id => identifier(id, "taskIds"));
    if (ids.length === 0 || ids.length > 100) throw new ActionValidationError("Provide 1–100 task IDs.");
    const result: Record<string, unknown> = { taskIds: ids };
    if ("status" in value) result.status = oneOf(value.status, TASK_STATUSES, "todo", "status") as TaskStatus;
    if ("priority" in value) result.priority = oneOf(value.priority, TASK_PRIORITIES, "Medium", "priority") as TaskPriority;
    if ("dueDate" in value) result.dueDate = day(value.dueDate, "dueDate");
    if ("projectId" in value) result.projectId = value.projectId ? uuid(value, "projectId") : null;
    if (Object.keys(result).length === 1) throw new ActionValidationError("Say what to change: status, priority, dueDate or projectId.");
    return result;
  }),
  workspaceAction("complete_task", "Complete task", "Mark a task as completed.", "none", {
    taskId: { type: "string", label: "Task ID", required: true },
  }, (input) => ({ taskId: uuid(isObject(input) ? input : {}, "taskId"), status: "done" })),
  workspaceAction("reopen_task", "Reopen task", "Reopen a completed task.", "none", {
    taskId: { type: "string", label: "Task ID", required: true },
  }, (input) => ({ taskId: uuid(isObject(input) ? input : {}, "taskId"), completed: false })),
  workspaceAction("delete_task", "Delete task", "Permanently delete a task.", "destructive", {
    taskId: { type: "string", label: "Task ID", required: true },
  }, (input) => ({ taskId: uuid(isObject(input) ? input : {}, "taskId") })),
  workspaceAction("delete_tasks", "Delete several tasks", "Permanently delete several tasks.", "destructive", {
    taskIds: { type: "list", label: "Task IDs", required: true },
  }, (input) => {
    const ids = stringList(isObject(input) ? input.taskIds : undefined, "taskIds").map(id => identifier(id, "taskIds"));
    if (ids.length === 0 || ids.length > 100) throw new ActionValidationError("Provide 1–100 task IDs.");
    return { taskIds: ids };
  }),

  /* Sub-tasks */
  workspaceAction("create_subtasks", "Add sub-tasks", "Add checklist steps (sub-tasks) to an existing or just-created task.", "none", {
    taskId: { type: "string", label: "Task ID", required: true },
    titles: { type: "list", label: "Sub-task titles", required: true },
  }, (input) => {
    const value = isObject(input) ? input : {};
    const titles = checklist(value.titles, "titles");
    if (titles.length === 0) throw new ActionValidationError("Provide at least one sub-task title.");
    return { taskId: uuid(value, "taskId"), titles };
  }),
  workspaceAction("update_subtask", "Update sub-task", "Rename a sub-task or tick it off.", "none", {
    subtaskId: { type: "string", label: "Sub-task ID", required: true },
    title: { type: "string", label: "Sub-task title" },
    completed: { type: "boolean", label: "Done" },
  }, (input) => {
    const value = isObject(input) ? input : {};
    const result: Record<string, unknown> = { subtaskId: uuid(value, "subtaskId") };
    if ("title" in value) result.title = str(value, "title", 200, true);
    if ("completed" in value) result.completed = bool(value, "completed");
    if (Object.keys(result).length === 1) throw new ActionValidationError("Say what to change: title or completed.");
    return result;
  }),
  workspaceAction("delete_subtask", "Remove sub-task", "Remove a sub-task from its task.", "destructive", {
    subtaskId: { type: "string", label: "Sub-task ID", required: true },
  }, (input) => ({ subtaskId: uuid(isObject(input) ? input : {}, "subtaskId") })),

  /* Ideas */
  workspaceAction("create_idea", "Create idea", "Capture an idea.", "none", {
    ref: REF_FIELD,
    title: { type: "string", label: "Idea title", required: true },
    description: { type: "text", label: "Description" },
    category: { type: "string", label: "Category" },
    color: { type: "string", label: "Color", options: COLORS },
    status: { type: "string", label: "Status", options: IDEA_STATUSES },
  }, (input) => {
    const value = isObject(input) ? input : {};
    return { ref: refName(value), title: str(value, "title", 100, true), description: str(value, "description", 4000, false, true), category: str(value, "category", 50) || "Personal", color: oneOf(value.color, COLORS, "yellow", "color") as Color, status: oneOf(value.status, IDEA_STATUSES, "Just an idea", "status") };
  }),
  workspaceAction("update_idea", "Update idea", "Edit an idea.", "none", {
    ideaId: { type: "string", label: "Idea ID", required: true },
    title: { type: "string", label: "Idea title" },
    description: { type: "text", label: "Description" },
    status: { type: "string", label: "Status", options: IDEA_STATUSES },
    category: { type: "string", label: "Category" },
  }, (input) => {
    const value = isObject(input) ? input : {};
    const result: Record<string, unknown> = { ideaId: uuid(value, "ideaId") };
    if ("title" in value) result.title = str(value, "title", 100, true);
    if ("description" in value) result.description = str(value, "description", 4000, false, true);
    if ("status" in value) result.status = oneOf(value.status, IDEA_STATUSES, "Just an idea", "status");
    if ("category" in value) result.category = str(value, "category", 50);
    return result;
  }),
  workspaceAction("delete_idea", "Delete idea", "Permanently delete an idea.", "destructive", {
    ideaId: { type: "string", label: "Idea ID", required: true },
  }, (input) => ({ ideaId: uuid(isObject(input) ? input : {}, "ideaId") })),
  workspaceAction("convert_idea", "Convert idea to project", "Turn an idea into a project (the idea is removed).", "none", {
    ref: REF_FIELD,
    ideaId: { type: "string", label: "Idea ID", required: true },
  }, (input) => ({ ref: refName(isObject(input) ? input : {}), ideaId: uuid(isObject(input) ? input : {}, "ideaId") })),

  /* Looking things up */
  workspaceAction("search_workspace", "Search workspace", "Search projects, tasks and ideas by words.", "none", {
    query: { type: "string", label: "Search query", required: true },
    scope: { type: "string", label: "Category", options: ["all", "projects", "tasks", "ideas"] },
  }, (input) => {
    const value = isObject(input) ? input : {};
    return { query: str(value, "query", 200, true), scope: oneOf(value.scope, ["all", "projects", "tasks", "ideas"] as const, "all", "scope") };
  }),
  workspaceAction("workspace_summary", "Workspace summary", "Summarize projects, tasks, overdue work and today’s priorities.", "none", {}, () => ({})),
  workspaceAction("task_report", "Task report", "Analyze task completion, overdue work and workload.", "none", {}, () => ({})),
  workspaceAction("project_report", "Project report", "Report each project’s progress and health.", "none", {}, () => ({})),

  /* Calendar */
  workspaceAction("list_calendar_events", "List calendar events", "List Google Calendar events for a date range.", "none", {
    from: { type: "date", label: "From" },
    to: { type: "date", label: "To" },
  }, (input) => {
    const value = isObject(input) ? input : {};
    return dateRange(value, "from", "to");
  }),
  workspaceAction("create_calendar_event", "Create calendar event", "Create a Google Calendar event (needs Google Calendar connected with event access).", "none", {
    title: { type: "string", label: "Event title", required: true },
    description: { type: "text", label: "Description" },
    location: { type: "string", label: "Location" },
    calendarId: { type: "string", label: "Calendar ID" },
    start: { type: "datetime", label: "Start (ISO)", required: true },
    end: { type: "datetime", label: "End (ISO)", required: true },
    allDay: { type: "boolean", label: "All day" },
    taskId: { type: "string", label: "Task ID", hint: "link the event to a task" },
  }, (input) => {
    const value = isObject(input) ? input : {};
    const allDay = bool(value, "allDay");
    const start = str(value, "start", 50, true);
    const end = str(value, "end", 50, true);
    if (allDay) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || end < start) throw new ActionValidationError("All-day events need start and end dates (the end date is not included).");
    } else if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(start) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(end) || new Date(end) <= new Date(start)) {
      throw new ActionValidationError("Timed events need a start and end date-time (YYYY-MM-DDTHH:MM, with a timezone offset), and the end must be after the start.");
    }
    return {
      title: str(value, "title", 300, true),
      description: str(value, "description", 8000, false, true),
      location: str(value, "location", 500),
      calendarId: str(value, "calendarId", 300) || "primary",
      start,
      end,
      allDay,
      ...(value.taskId ? { taskId: uuid(value, "taskId") } : {}),
    };
  }),
  workspaceAction("update_calendar_event", "Update calendar event", "Edit a Google Calendar event.", "none", {
    eventId: { type: "string", label: "Event ID", required: true },
    title: { type: "string", label: "Event title" },
    description: { type: "text", label: "Description" },
    location: { type: "string", label: "Location" },
    start: { type: "datetime", label: "Start (ISO)" },
    end: { type: "datetime", label: "End (ISO)" },
    allDay: { type: "boolean", label: "All day" },
  }, (input) => {
    const value = isObject(input) ? input : {};
    const result: Record<string, unknown> = { eventId: uuid(value, "eventId") };
    if ("title" in value) result.title = str(value, "title", 300, true);
    if ("description" in value) result.description = str(value, "description", 8000, false, true);
    if ("location" in value) result.location = str(value, "location", 500);
    if ("start" in value) result.start = str(value, "start", 50, true);
    if ("end" in value) result.end = str(value, "end", 50, true);
    if ("allDay" in value) result.allDay = bool(value, "allDay");
    return result;
  }),
  workspaceAction("delete_calendar_event", "Delete calendar event", "Delete a Google Calendar event.", "destructive", {
    eventId: { type: "string", label: "Event ID", required: true },
  }, (input) => ({ eventId: uuid(isObject(input) ? input : {}, "eventId") })),

  /* Reminders */
  workspaceAction("list_reminders", "List reminders", "List configured task reminders.", "none", {}, () => ({})),
  workspaceAction("create_reminder", "Set reminder", "Set or change a task reminder.", "none", {
    taskId: { type: "string", label: "Task ID", required: true },
    enabled: { type: "boolean", label: "Enabled" },
    timing: { type: "string", label: "Timing", options: REMINDER_TIMINGS },
    dueTime: { type: "string", label: "Due time (HH:MM)" },
    customLocal: { type: "datetime", label: "Custom date/time" },
  }, (input) => {
    const value = isObject(input) ? input : {};
    const enabled = value.enabled === undefined ? true : bool(value, "enabled");
    const timing = oneOf(value.timing, REMINDER_TIMINGS, "1h_before", "timing") as ReminderTiming;
    return { taskId: uuid(value, "taskId"), enabled, timing, dueTime: clock(value.dueTime, "dueTime"), customLocal: timing === "custom" ? str(value, "customLocal", 40, true) : null };
  }),
  workspaceAction("cancel_reminder", "Turn off reminder", "Disable a task reminder.", "none", {
    taskId: { type: "string", label: "Task ID", required: true },
  }, (input) => ({ taskId: uuid(isObject(input) ? input : {}, "taskId"), enabled: false })),
  workspaceAction("delete_reminder", "Remove reminder", "Remove a task reminder.", "none", {
    taskId: { type: "string", label: "Task ID", required: true },
  }, (input) => ({ taskId: uuid(isObject(input) ? input : {}, "taskId") })),
];

export const ACTION_BY_ID: Record<string, AIActionDefinition> = Object.fromEntries(FOLIO_AI_ACTIONS.map(action => [action.id, action]));

export function validateActionPlan(input: unknown): { id: string; params: Record<string, unknown> }[] {
  if (!Array.isArray(input) || input.length === 0) throw new ActionValidationError("The plan has no actions.");
  if (input.length > MAX_PLAN_ACTIONS) throw new ActionValidationError(`The plan has ${input.length} actions; one plan can hold at most ${MAX_PLAN_ACTIONS}. Use the bulk actions (create_tasks, create_milestones) to make it shorter.`);
  return input.map((entry, index) => {
    if (!isObject(entry) || typeof entry.id !== "string") throw new ActionValidationError(`Action ${index + 1} is missing an id.`);
    const action = ACTION_BY_ID[entry.id];
    if (!action) throw new ActionValidationError(`Action ${index + 1} (“${entry.id.slice(0, 60)}”) is not one of Folio AI’s actions.`);
    try {
      return { id: action.id, params: action.validate(entry.params) };
    } catch (error) {
      if (error instanceof ActionValidationError) throw new ActionValidationError(`Action ${index + 1} (${action.id}): ${error.message}`);
      throw error;
    }
  });
}

export { ActionValidationError };
export const AI_ACTION_PLAN_OPEN = "[AI_ACTION_PLAN]";
export const AI_ACTION_PLAN_CLOSE = "[/AI_ACTION_PLAN]";

// extractActionPlan lives in "./intent-pipeline". It used to be here and load that file with require(),
// which made the two files depend on each other. The production browser bundle then left the whole
// reply-reading code out, and every chat reply failed after it arrived.
