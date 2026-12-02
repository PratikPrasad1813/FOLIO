import assert from "node:assert/strict";
import test from "node:test";
import { extractActionPlan, parseNaturalLanguageIntent, repairAndExtractActionPlan } from "./intent-pipeline";

const PLAN = {
  actions: [
    { id: "create_project", params: { name: "Maths Test Prep", priority: "High" } },
    { id: "create_tasks", params: { tasks: [{ title: "Revise AP and GP" }, { title: "Surface area" }] } },
  ],
};

test("reads a plan inside the [AI_ACTION_PLAN] tags", () => {
  const reply = `Good luck!\n\n[AI_ACTION_PLAN]\n${JSON.stringify(PLAN)}\n[/AI_ACTION_PLAN]`;
  const actions = extractActionPlan(reply);
  assert.equal(actions?.length, 2);
  assert.equal(actions?.[0].id, "create_project");
});

test("reads a plan the model wrapped in a ```json fence (what Gemini often does)", () => {
  const reply = `Here is a plan.\n\n\`\`\`json\n${JSON.stringify(PLAN)}\n\`\`\``;
  assert.equal(extractActionPlan(reply)?.length, 2);
});

test("a normal answer has no plan, and odd input never throws", () => {
  assert.equal(extractActionPlan("An arithmetic progression adds the same number each time."), null);
  assert.equal(extractActionPlan(""), null);
  assert.equal(extractActionPlan("[AI_ACTION_PLAN]{not json"), null);
  assert.equal(repairAndExtractActionPlan(undefined as unknown as string), null);
});

test("the request parser turns a 'make a project' message into an action", () => {
  const result = parseNaturalLanguageIntent("Tomorrow is my maths test. The topics are arithmetic progression, geometric progression, propositions, surface area, and linear equations. Make a project and add tasks to it");
  assert.ok(result && result.actions.length >= 1);
  assert.equal(result?.actions[0].id, "create_project");
  assert.equal(result?.actions[0].params.name, "Maths Test Prep");
  assert.ok(result.actions[0].params.dueDate);
  const taskAction = result.actions.find((action) => action.id === "create_tasks");
  assert.ok(taskAction);
  assert.ok((taskAction?.params.tasks as { title: string }[]).some((task) => task.title.includes("arithmetic progression")));
});

test("the request parser leaves ordinary questions alone", () => {
  assert.equal(parseNaturalLanguageIntent("What is an arithmetic progression?"), null);
});

test("the request parser breaks an app-building prompt into project, milestone and task actions", () => {
  const result = parseNaturalLanguageIntent("I am making an app named Folio. It should manage projects, tasks and ideas.");
  assert.ok(result);
  assert.equal(result?.actions[0].id, "create_project");
  assert.equal(result?.actions[0].params.name, "Folio");
  assert.ok(result?.actions.some((action) => action.id === "create_milestone"));
  assert.ok(result?.actions.some((action) => action.id === "create_tasks"));
  const tasks = result?.actions.find((action) => action.id === "create_tasks")?.params.tasks as { title: string; dueDate: string | null; priority: string }[];
  assert.ok(tasks.some((task) => task.title.includes("Research")));
  assert.ok(tasks.every((task) => typeof task.priority === "string"));
  assert.ok(tasks.every((task) => Boolean(task.dueDate)));
});
