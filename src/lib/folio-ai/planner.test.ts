import assert from "node:assert/strict";
import test from "node:test";
import { FOLIO_AI_ACTIONS, MAX_BULK_TASKS, validateActionPlan } from "./actions";
import { fitConversation } from "./conversation";
import { buildOperatingManual } from "./operating-manual";
import { formatWorkspaceContext, type ContextInput } from "./workspace-context";

const P1 = "11111111-1111-4111-8111-111111111111";
const T1 = "22222222-2222-4222-8222-222222222221";
const T2 = "22222222-2222-4222-8222-222222222222";
const M1 = "33333333-3333-4333-8333-333333333331";

function workspace(overrides: Partial<ContextInput> = {}): ContextInput {
  return {
    userName: "Pratik",
    // 2026-12-04 07:30 UTC = 13:00 in India
    now: new Date("2026-12-04T07:30:00Z"),
    timezone: "Asia/Calcutta",
    projects: [{ id: P1, name: "Maths Test", description: "Class 10 test", status: "Active", priority: "High", category: "School", startDate: null, dueDate: "2026-12-05", favorite: false, archived: false }],
    tasks: [
      { id: T1, title: "Finish arithmetic progressions", projectId: P1, milestoneId: M1, status: "todo", completed: false, priority: "Urgent", startDate: null, dueDate: "2026-12-03", labels: ["maths"], estimateMinutes: 60, completedAt: null },
      { id: T2, title: "Revise surface area", projectId: P1, milestoneId: null, status: "in_progress", completed: false, priority: "High", startDate: null, dueDate: "2026-12-05", labels: [], estimateMinutes: null, completedAt: null },
      { id: "22222222-2222-4222-8222-222222222223", title: "Buy a compass", projectId: null, milestoneId: null, status: "done", completed: true, priority: "Low", startDate: null, dueDate: null, labels: [], estimateMinutes: null, completedAt: "2026-12-02T10:00:00Z" },
    ],
    subtasks: [{ id: "44444444-4444-4444-8444-444444444441", taskId: T1, title: "Do ten practice sums", completed: false }],
    milestones: [{ id: M1, projectId: P1, title: "Algebra done", dueDate: "2026-12-04", completed: false }],
    ideas: [{ id: "55555555-5555-4555-8555-555555555551", title: "Flash cards", status: "Just an idea", category: "School" }],
    calendar: null,
    ...overrides,
  };
}

test("the snapshot starts from today's date and time in the person's own timezone", () => {
  const text = formatWorkspaceContext(workspace());
  assert.match(text, /Friday 4 December 2026 \(2026-12-04\), 13:00 in the timezone Asia\/Calcutta/);
  assert.match(text, /The person is Pratik/);
});

test("every project, milestone, task and sub-task is listed with the id the AI must use", () => {
  const text = formatWorkspaceContext(workspace());
  for (const id of [P1, T1, T2, M1, "44444444-4444-4444-8444-444444444441"]) assert.ok(text.includes(`[${id}]`), `missing ${id}`);
  assert.match(text, /milestone “Algebra done”/);
  assert.match(text, /1 day overdue|yesterday/);
});

test("overdue work comes first and completed work is not listed as open", () => {
  const text = formatWorkspaceContext(workspace());
  const open = text.slice(text.indexOf("## Open tasks"), text.indexOf("## Finished"));
  assert.ok(open.indexOf("Finish arithmetic progressions") < open.indexOf("Revise surface area"));
  assert.ok(!open.includes("Buy a compass"));
  assert.match(text, /## Finished in the last 7 days[\s\S]*Buy a compass/);
});

test("the AI is told how busy each coming day is, and whether the calendar is connected", () => {
  const text = formatWorkspaceContext(workspace());
  assert.match(text, /Workload by day: .*2026-12-05 \(Sat\): 1 task/);
  assert.match(text, /Google Calendar is not connected/);
  const withCalendar = formatWorkspaceContext(workspace({ calendar: [{ id: "evt1", title: "Maths class", allDay: false, startAt: "2026-12-04T09:00:00Z", endAt: "2026-12-04T10:00:00Z", startDate: null, endDate: null }] }));
  assert.match(withCalendar, /Maths class[^\n]*2026-12-04 14:30/);
});

test("an empty workspace still reads sensibly", () => {
  const text = formatWorkspaceContext(workspace({ projects: [], tasks: [], subtasks: [], milestones: [], ideas: [] }));
  assert.match(text, /\(none yet\)/);
  assert.match(text, /0 open tasks/);
});

test("a very large workspace is shortened to fit, and says so", () => {
  const tasks = Array.from({ length: 600 }, (_, index) => ({
    id: `66666666-6666-4666-8666-${String(index).padStart(12, "0")}`, title: `A fairly long task title number ${index} about something`, projectId: P1, milestoneId: null, status: "todo", completed: false, priority: "Medium", startDate: null, dueDate: `2026-12-${String((index % 27) + 4).padStart(2, "0")}`, labels: ["alpha", "beta"], estimateMinutes: 30, completedAt: null,
  }));
  const text = formatWorkspaceContext(workspace({ tasks }), 9_000);
  assert.ok(text.length <= 9_000, `was ${text.length}`);
  assert.match(text, /more open tasks are not listed|rest of the workspace is not shown/);
});

test("text with odd quotes and line breaks cannot break the layout", () => {
  const text = formatWorkspaceContext(workspace({ projects: [{ ...workspace().projects[0], name: 'Line one\nline "two"', description: "x\n\ny" }] }));
  assert.ok(!/Line one\nline/.test(text));
});

test("the manual lists every real action and both protocols", () => {
  const manual = buildOperatingManual({ assistantName: "Nova", style: "calm", presentation: "neutral" });
  for (const action of FOLIO_AI_ACTIONS) assert.ok(manual.includes(action.id), `missing ${action.id}`);
  assert.match(manual, /You are Nova/);
  assert.match(manual, /communication style is calm/);
  assert.match(manual, /\[AI_ACTION_PLAN\]/);
  assert.match(manual, /\[AI_QUESTIONS\]/);
  assert.match(manual, /\$launch|\$ref|ref/);
  assert.ok(manual.length < 18_000, `manual is ${manual.length} characters`);
});

test("the manual teaches how to plan, not what to answer to particular words", () => {
  const manual = buildOperatingManual();
  assert.match(manual, /milestones/i);
  assert.match(manual, /Only when you are genuinely stuck|ONLY when you are genuinely stuck/i);
  assert.ok(!/\b(?:maths?|exams?|tests?|orion|homework|syllabus)\b/i.test(manual.replace(/Shape of a plan[\s\S]*$/, "")), "the planning advice must not be about particular subjects");
});

test("a long chat is cut from its oldest end and still starts with the person", () => {
  const messages = [
    { role: "user" as const, content: "a".repeat(300) },
    { role: "assistant" as const, content: "b".repeat(300) },
    { role: "user" as const, content: "c".repeat(300) },
    { role: "assistant" as const, content: "d".repeat(300) },
    { role: "user" as const, content: "latest question" },
  ];
  const fitted = fitConversation(messages, 700);
  assert.equal(fitted[fitted.length - 1].content, "latest question");
  assert.equal(fitted[0].role, "user");
  assert.ok(fitted.reduce((sum, message) => sum + message.content.length, 0) <= 700);
  assert.equal(fitConversation([{ role: "user", content: "z".repeat(5000) }], 1000)[0].content.length, 1000);
});

test("plans can be big: milestones, tasks with sub-tasks, refs, and up to the bulk limit", () => {
  const tasks = Array.from({ length: MAX_BULK_TASKS }, (_, index) => ({ title: `Task ${index}`, milestoneId: "$m1", subtasks: ["a", "b"] }));
  const plan = validateActionPlan([
    { id: "create_project", params: { ref: "p", name: "Big" } },
    { id: "create_milestones", params: { projectId: "$p", milestones: [{ ref: "m1", title: "One" }] } },
    { id: "create_tasks", params: { projectId: "$p", tasks } },
  ]);
  assert.equal((plan[2].params.tasks as unknown[]).length, MAX_BULK_TASKS);
  assert.throws(() => validateActionPlan([{ id: "create_tasks", params: { tasks: [...tasks, { title: "one too many" }] } }]), /1–40 tasks/);
});

test("dates must be real, start before due, and ids must be real or refs", () => {
  assert.throws(() => validateActionPlan([{ id: "create_task", params: { title: "x", dueDate: "2026-02-30" } }]), /real date/);
  assert.throws(() => validateActionPlan([{ id: "create_task", params: { title: "x", startDate: "2026-12-10", dueDate: "2026-12-01" } }]), /start date must be on or before/);
  assert.throws(() => validateActionPlan([{ id: "update_task", params: { taskId: "the first one", priority: "High" } }]), /not an id from the workspace snapshot/);
  assert.doesNotThrow(() => validateActionPlan([{ id: "update_task", params: { taskId: T1, priority: "high" } }]));
});
