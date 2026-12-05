/**
 * Reading what Folio AI writes.
 *
 * A reply from the model is normal text, and it may end with one of two "blocks":
 *
 *   [AI_ACTION_PLAN]{"actions":[…]}[/AI_ACTION_PLAN]     changes Folio (shown as a plan to approve)
 *   [AI_QUESTIONS]{"questions":[…]}[/AI_QUESTIONS]       asks the person to choose (shown as buttons)
 *
 * Models are not perfect at writing JSON, so this file reads it carefully: strict JSON first, then a
 * small repair step that fixes the usual slips (comments, trailing commas, single quotes, raw line
 * breaks inside text). It never throws: a reply with nothing usable is just a normal answer, and a
 * block that is present but unusable is reported as a `problem` so the server can ask the model to
 * fix it (see reply-repair in the generate route).
 *
 * This file is shared by the browser and the server. It must not import anything that imports it back.
 */
import {
  ActionValidationError,
  AI_ACTION_PLAN_CLOSE,
  AI_ACTION_PLAN_OPEN,
  validateActionPlan,
} from "./actions";

export const AI_QUESTIONS_OPEN = "[AI_QUESTIONS]";
export const AI_QUESTIONS_CLOSE = "[/AI_QUESTIONS]";

export type PlanAction = { id: string; params: Record<string, unknown> };

export interface AIQuestion {
  id: string;
  question: string;
  options: string[];
  /** True when the person may pick more than one answer. */
  multiple: boolean;
}

export const MAX_QUESTIONS = 4;
export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 8;

/** Names a model might use for an action, mapped to the real one. */
export function normalizeActionId(raw: string): string {
  const clean = raw.trim().toLowerCase().replace(/[- ]/g, "_");
  const ALIASES: Record<string, string> = {
    add_project: "create_project",
    new_project: "create_project",
    createproject: "create_project",
    create_projects: "create_project",

    add_task: "create_task",
    new_task: "create_task",
    createtask: "create_task",
    insert_task: "create_task",

    add_tasks: "create_tasks",
    new_tasks: "create_tasks",
    createtasks: "create_tasks",
    bulk_create_tasks: "create_tasks",

    edit_task: "update_task",
    updatetask: "update_task",
    modify_task: "update_task",
    edit_tasks: "update_tasks",
    bulk_update_tasks: "update_tasks",

    finish_task: "complete_task",
    completetask: "complete_task",
    mark_task_completed: "complete_task",
    mark_completed: "complete_task",
    done_task: "complete_task",

    reopentask: "reopen_task",
    uncomplete_task: "reopen_task",

    deletetask: "delete_task",
    remove_task: "delete_task",

    deletetasks: "delete_tasks",
    remove_tasks: "delete_tasks",

    add_milestone: "create_milestone",
    new_milestone: "create_milestone",
    createmilestone: "create_milestone",
    add_milestones: "create_milestones",
    new_milestones: "create_milestones",
    createmilestones: "create_milestones",
    edit_milestone: "update_milestone",
    modify_milestone: "update_milestone",
    finish_milestone: "complete_milestone",
    reach_milestone: "complete_milestone",
    remove_milestone: "delete_milestone",

    add_subtask: "create_subtasks",
    add_subtasks: "create_subtasks",
    create_subtask: "create_subtasks",
    new_subtask: "create_subtasks",
    edit_subtask: "update_subtask",
    complete_subtask: "update_subtask",
    remove_subtask: "delete_subtask",

    add_idea: "create_idea",
    createidea: "create_idea",
    capture_idea: "create_idea",
    new_idea: "create_idea",

    edit_idea: "update_idea",
    updateidea: "update_idea",

    deleteidea: "delete_idea",
    remove_idea: "delete_idea",

    convertidea: "convert_idea",
    convert_idea_to_project: "convert_idea",

    createreminder: "create_reminder",
    set_reminder: "create_reminder",
    setreminder: "create_reminder",
    add_reminder: "create_reminder",

    cancelreminder: "cancel_reminder",
    deletereminder: "delete_reminder",

    search: "search_workspace",
    searchworkspace: "search_workspace",
    workspacesummary: "workspace_summary",
    taskreport: "task_report",
    projectreport: "project_report",
  };
  return ALIASES[clean] || clean;
}

/* ------------------------------------------------------------------ */
/* Reading JSON the way a model writes it                              */
/* ------------------------------------------------------------------ */

/**
 * Fixes the usual slips in model-written JSON without touching text inside strings:
 * comments, trailing commas, single-quoted or curly-quoted strings, unquoted keys,
 * Python-style True/False/None, and raw line breaks inside a string.
 */
export function repairJson(raw: string): string {
  const text = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .replace(/\[\/?(?:AI_ACTION_PLAN|AI_QUESTIONS)\]/gi, "");
  let out = "";
  let i = 0;
  const n = text.length;
  const isSpace = (c: string) => c === " " || c === "\n" || c === "\r" || c === "\t";
  const lastSignificant = () => {
    for (let k = out.length - 1; k >= 0; k--) if (!isSpace(out[k])) return out[k];
    return "";
  };
  const readString = (quote: string, closers: string[]) => {
    // i is just after the opening quote. Always writes a double-quoted JSON string.
    let value = "";
    while (i < n) {
      const c = text[i];
      if (c === "\\") {
        const next = text[i + 1] ?? "";
        if (next === "'") value += "'";
        else value += c + next;
        i += 2;
        continue;
      }
      if (closers.includes(c)) { i++; break; }
      if (c === "\n") value += "\\n";
      else if (c === "\r") { /* dropped */ }
      else if (c === "\t") value += "\\t";
      else if (c === '"' && quote !== '"') value += '\\"';
      else value += c;
      i++;
    }
    return `"${value}"`;
  };
  while (i < n) {
    const c = text[i];
    if (c === '"') { i++; out += readString('"', ['"']); continue; }
    if (c === "'") { i++; out += readString("'", ["'"]); continue; }
    if (c === "“" || c === "”") { i++; out += readString("“", ["”", "“"]); continue; }
    if (c === "/" && text[i + 1] === "/") { while (i < n && text[i] !== "\n") i++; continue; }
    if (c === "/" && text[i + 1] === "*") { i += 2; while (i < n && !(text[i] === "*" && text[i + 1] === "/")) i++; i += 2; continue; }
    if (c === ",") {
      let k = i + 1;
      while (k < n && isSpace(text[k])) k++;
      if (text[k] === "}" || text[k] === "]") { i++; continue; }
    }
    if (/[A-Za-z_]/.test(c)) {
      let k = i;
      while (k < n && /[A-Za-z0-9_$-]/.test(text[k])) k++;
      const word = text.slice(i, k);
      let after = k;
      while (after < n && isSpace(text[after])) after++;
      const prev = lastSignificant();
      if (text[after] === ":" && (prev === "{" || prev === ",")) out += `"${word}"`;
      else if (word === "True") out += "true";
      else if (word === "False") out += "false";
      else if (word === "None") out += "null";
      else out += word;
      i = k;
      continue;
    }
    out += c;
    i++;
  }
  return out.trim();
}

/** JSON.parse, falling back to repairJson. Throws when neither works. */
export function parseModelJson(raw: string): unknown {
  const text = raw.trim();
  try {
    return JSON.parse(text);
  } catch {
    return JSON.parse(repairJson(text));
  }
}

/** The end of the JSON value that starts at `start` ("{" or "["), or -1 when it is never closed. Strings are respected. */
function balancedEnd(text: string, start: number): number {
  const open = text[start];
  const close = open === "{" ? "}" : "]";
  let depth = 0;
  let inString: string | null = null;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") { i++; continue; }
      if (c === inString) inString = null;
      continue;
    }
    if (c === '"') { inString = c; continue; }
    if (c === open) depth++;
    else if (c === close) {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

interface Block { start: number; end: number; raw: string; tagged: boolean }

/** Finds the text of a block between its tags; an unclosed block runs to the end of the reply. */
function findTagged(content: string, open: string, close: string): Block | null {
  const start = content.indexOf(open);
  if (start < 0) return null;
  const closeAt = content.lastIndexOf(close);
  const end = closeAt > start ? closeAt + close.length : content.length;
  const raw = content.slice(start + open.length, closeAt > start ? closeAt : content.length);
  return { start, end, raw, tagged: true };
}

/** Candidate plan JSON: tagged block first, then a ```json fence, then a bare {"actions": …} object, then a bare array. */
function planCandidates(content: string): Block[] {
  const found: Block[] = [];
  const tagged = findTagged(content, AI_ACTION_PLAN_OPEN, AI_ACTION_PLAN_CLOSE);
  if (tagged) found.push(tagged);
  const fence = /```(?:json)?\s*([\s\S]*?)```/gi;
  for (let m = fence.exec(content); m; m = fence.exec(content)) {
    if (/"actions"|'actions'|\bactions\s*:/.test(m[1])) found.push({ start: m.index, end: m.index + m[0].length, raw: m[1], tagged: false });
  }
  const bare = /\{\s*["']?actions["']?\s*:/.exec(content);
  if (bare) {
    const end = balancedEnd(content, bare.index);
    found.push({ start: bare.index, end: end < 0 ? content.length : end, raw: content.slice(bare.index, end < 0 ? content.length : end), tagged: false });
  }
  const array = /\[\s*\{\s*["']?id["']?\s*:\s*["'][a-z_]+["']/i.exec(content);
  if (array && !tagged) {
    const end = balancedEnd(content, array.index);
    if (end > 0) found.push({ start: array.index, end, raw: content.slice(array.index, end), tagged: false });
  }
  return found;
}

function actionList(parsed: unknown): unknown[] | null {
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === "object") {
    const record = parsed as Record<string, unknown>;
    if (Array.isArray(record.actions)) return record.actions;
    if (record.plan && typeof record.plan === "object" && Array.isArray((record.plan as Record<string, unknown>).actions)) return (record.plan as Record<string, unknown>).actions as unknown[];
  }
  return null;
}

function readPlanBlock(raw: string): { plan: PlanAction[] } | { problem: string } {
  let parsed: unknown;
  try {
    parsed = parseModelJson(raw);
  } catch {
    return { problem: "The action plan is not valid JSON. It may have been cut off before the end; if so, write a shorter plan (fewer words in descriptions, and use create_tasks / create_milestones to group steps)." };
  }
  const list = actionList(parsed);
  if (!list || list.length === 0) return { problem: "The action plan has no \"actions\" list." };
  const normalised = list.map(item => {
    if (!item || typeof item !== "object" || Array.isArray(item) || typeof (item as Record<string, unknown>).id !== "string") return item;
    const record = item as Record<string, unknown>;
    const id = normalizeActionId(record.id as string);
    const params = record.params && typeof record.params === "object" && !Array.isArray(record.params) ? { ...(record.params as Record<string, unknown>) } : {};
    if ((id === "create_project" || id === "update_project") && params.name === undefined) {
      const alias = params.title ?? params.projectName;
      if (typeof alias === "string") params.name = alias;
    }
    return { ...record, id, params };
  });
  try {
    return { plan: validateActionPlan(normalised) };
  } catch (error) {
    if (error instanceof ActionValidationError) return { problem: error.message };
    return { problem: "The action plan could not be checked." };
  }
}

/* ------------------------------------------------------------------ */
/* Questions with choices                                              */
/* ------------------------------------------------------------------ */

function readQuestionBlock(raw: string): { questions: AIQuestion[] } | { problem: string } {
  let parsed: unknown;
  try {
    parsed = parseModelJson(raw);
  } catch {
    return { problem: "The questions block is not valid JSON." };
  }
  const list = Array.isArray(parsed) ? parsed : parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>).questions : null;
  if (!Array.isArray(list) || list.length === 0) return { problem: "The questions block has no \"questions\" list." };
  if (list.length > MAX_QUESTIONS) return { problem: `Ask at most ${MAX_QUESTIONS} questions at a time.` };
  const questions: AIQuestion[] = [];
  for (let index = 0; index < list.length; index++) {
    const entry = list[index];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return { problem: `Question ${index + 1} is not an object.` };
    const record = entry as Record<string, unknown>;
    const question = typeof record.question === "string" ? record.question.replace(/\s+/g, " ").trim() : "";
    if (question.length < 3) return { problem: `Question ${index + 1} has no question text.` };
    const rawOptions = Array.isArray(record.options) ? record.options : [];
    const options = [...new Set(rawOptions
      .map(option => (typeof option === "string" ? option : option && typeof option === "object" && typeof (option as Record<string, unknown>).label === "string" ? (option as Record<string, string>).label : ""))
      .map(option => option.replace(/\s+/g, " ").trim().slice(0, 120))
      .filter(Boolean))];
    if (options.length < MIN_OPTIONS) return { problem: `Question ${index + 1} needs at least ${MIN_OPTIONS} different answer options.` };
    questions.push({
      id: typeof record.id === "string" && /^[A-Za-z0-9_-]{1,30}$/.test(record.id) ? record.id : `q${index + 1}`,
      question: question.slice(0, 300),
      options: options.slice(0, MAX_OPTIONS),
      multiple: record.multiple === true,
    });
  }
  return { questions };
}

/* ------------------------------------------------------------------ */
/* One reading of a whole reply                                        */
/* ------------------------------------------------------------------ */

export interface ReplyAnalysis {
  /** The validated plan, or null. Never set when questions are asked: answers come first. */
  plan: PlanAction[] | null;
  questions: AIQuestion[] | null;
  /** Set when a plan or questions block is in the reply but cannot be used. Plain English, written for the model. */
  problem: string | null;
}

export function analyseReply(content: string): ReplyAnalysis {
  const empty: ReplyAnalysis = { plan: null, questions: null, problem: null };
  if (!content || typeof content !== "string") return empty;
  try {
    const questionBlock = findTagged(content, AI_QUESTIONS_OPEN, AI_QUESTIONS_CLOSE);
    if (questionBlock) {
      const read = readQuestionBlock(questionBlock.raw);
      return "questions" in read ? { plan: null, questions: read.questions, problem: null } : { ...empty, problem: read.problem };
    }
    const candidates = planCandidates(content);
    let problem: string | null = null;
    for (const candidate of candidates) {
      const read = readPlanBlock(candidate.raw);
      if ("plan" in read) return { plan: read.plan, questions: null, problem: null };
      problem ??= read.problem;
    }
    // A bare fence or object only counts as an attempt at a plan when it really looked like one.
    return { ...empty, problem: candidates.length ? problem : null };
  } catch {
    // Reading a reply must never be what stops a chat: nothing usable is a normal answer.
    return empty;
  }
}

/** Extract an action plan from an assistant reply, if a valid one is present. */
export function extractActionPlan(content: string): PlanAction[] | null {
  return analyseReply(content).plan;
}

/** Same as extractActionPlan (kept under its older name). */
export function repairAndExtractActionPlan(content: string): PlanAction[] | null {
  return extractActionPlan(content);
}

export function extractQuestions(content: string): AIQuestion[] | null {
  return analyseReply(content).questions;
}

/** The reply as the person should read it: without the plan or questions blocks. */
export function stripProtocolBlocks(content: string): string {
  let text = content;
  const questionBlock = findTagged(text, AI_QUESTIONS_OPEN, AI_QUESTIONS_CLOSE);
  if (questionBlock) text = `${text.slice(0, questionBlock.start)}${text.slice(questionBlock.end)}`;
  const planTagged = findTagged(text, AI_ACTION_PLAN_OPEN, AI_ACTION_PLAN_CLOSE);
  if (planTagged) text = `${text.slice(0, planTagged.start)}${text.slice(planTagged.end)}`;
  // A stray closing tag from a block whose opening tag was lost.
  for (const tag of [AI_ACTION_PLAN_CLOSE, AI_QUESTIONS_CLOSE]) {
    const at = text.indexOf(tag);
    if (at >= 0) text = text.slice(0, at);
  }
  // A plan the model wrote without the tags: remove it too, so it never shows as raw JSON.
  const ranges = planCandidates(text)
    .filter(candidate => !candidate.tagged)
    .map(candidate => [candidate.start, candidate.end] as [number, number])
    .sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([range[0], range[1]]);
  }
  for (const [from, to] of merged.reverse()) text = `${text.slice(0, from)}${text.slice(to)}`;
  return text.replace(/\n{3,}/g, "\n\n").trim();
}

/* ------------------------------------------------------------------ */
/* Asking the model to fix its own block                               */
/* ------------------------------------------------------------------ */

/** The follow-up message that asks the model to resend only the block that could not be used. */
export function repairRequest(problem: string): string {
  return [
    "[Folio] Your last reply could not be used as written.",
    `Problem: ${problem}`,
    "Send only the corrected block now: the same kind of block as before, complete and valid JSON, wrapped in its tags",
    `(${AI_ACTION_PLAN_OPEN}…${AI_ACTION_PLAN_CLOSE} or ${AI_QUESTIONS_OPEN}…${AI_QUESTIONS_CLOSE}). Do not repeat the explanation and do not apologise.`,
    "Use only ids from the workspace snapshot, or $refs to things created earlier in the same plan. Keep the text short so the block is not cut off.",
  ].join("\n");
}

/** The tagged block (tags included) from a repair reply, or null. */
export function blockFromRepair(reply: string): string | null {
  for (const [open, close] of [[AI_QUESTIONS_OPEN, AI_QUESTIONS_CLOSE], [AI_ACTION_PLAN_OPEN, AI_ACTION_PLAN_CLOSE]] as const) {
    const block = findTagged(reply, open, close);
    if (block && block.raw.trim()) return `${open}\n${block.raw.trim()}\n${close}`;
  }
  const candidate = planCandidates(reply)[0];
  return candidate ? `${AI_ACTION_PLAN_OPEN}\n${candidate.raw.trim()}\n${AI_ACTION_PLAN_CLOSE}` : null;
}

/** The first reply with its unusable block swapped for the repaired one. */
export function spliceRepair(original: string, block: string): string {
  const lead = stripProtocolBlocks(original);
  return `${lead}${lead ? "\n\n" : ""}${block}`;
}
