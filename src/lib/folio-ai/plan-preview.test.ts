import assert from "node:assert/strict";
import test from "node:test";
import { countPlan, describePlan, formatPlanDate, summarisePlan, type PlanActionLike } from "./plan-preview";

const PLAN: PlanActionLike[] = [
  { id: "create_project", params: { ref: "p", name: "Orion", description: "A new app", priority: "High", dueDate: "2026-12-30" } },
  { id: "create_milestones", params: { projectId: "$p", milestones: [{ ref: "m1", title: "Research", dueDate: "2026-12-10" }, { ref: "m2", title: "Prototype", dueDate: "2026-12-20" }] } },
  { id: "create_tasks", params: { projectId: "$p", tasks: [
    { title: "Interview five users", milestoneId: "$m1", priority: "Urgent", dueDate: "2026-12-06", estimateMinutes: 90, subtasks: ["Write questions", "Book calls"] },
    { title: "Sketch the home screen", milestoneId: "$m2", priority: "Medium", labels: ["design"] },
  ] } },
];

test("a new project is described with its milestones and tasks inside it", () => {
  const steps = describePlan(PLAN);
  assert.deepEqual(steps.map(step => step.kind), ["project", "milestones", "tasks"]);
  assert.deepEqual(steps.map(step => step.nested), [false, true, true]);
  assert.equal(steps[0].lines[0].text, "Orion");
  assert.ok(steps[0].lines[0].chips.includes("High priority"));
  assert.equal(steps[1].lines.length, 2);
});

test("a task shows its milestone by name, its priority, date and estimate", () => {
  const task = describePlan(PLAN)[2].lines[0];
  assert.equal(task.text, "Interview five users");
  assert.ok(task.chips.includes("Urgent"));
  assert.ok(task.chips.includes("milestone: Research"));
  assert.ok(task.chips.includes("1.5 h"));
  assert.ok(task.chips.some(chip => chip.startsWith("due ")));
  assert.match(task.note ?? "", /2 sub-tasks: Write questions · Book calls/);
});

test("changes to existing items use the item's name, not its id", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const steps = describePlan([{ id: "update_task", params: { taskId: id, priority: "Urgent", dueDate: "2026-12-05" } }], new Map([[id, "Finish chapter 3"]]));
  assert.equal(steps[0].heading, "Update task");
  assert.equal(steps[0].lines[0].text, "Finish chapter 3");
  assert.ok(steps[0].lines[0].chips.includes("Priority: Urgent"));
});

test("an id that is not in the workspace is described in plain words", () => {
  const steps = describePlan([{ id: "delete_task", params: { taskId: "22222222-2222-4222-8222-222222222222" } }]);
  assert.equal(steps[0].destructive, true);
  assert.match(steps[0].lines[0].text, /no longer in your workspace/);
});

test("counts and the one-line summary", () => {
  const counts = countPlan(PLAN);
  assert.deepEqual(counts, { projects: 1, milestones: 2, tasks: 2, subtasks: 2, other: 0 });
  assert.equal(summarisePlan(PLAN), "1 project · 2 milestones · 2 tasks · 2 sub-tasks");
});

test("dates read naturally and odd values are left as written", () => {
  assert.equal(formatPlanDate("2026-12-10"), "Thu 10 Dec");
  assert.equal(formatPlanDate("next week"), "next week");
});
