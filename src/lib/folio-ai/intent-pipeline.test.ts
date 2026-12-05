import assert from "node:assert/strict";
import test from "node:test";
import {
  analyseReply,
  blockFromRepair,
  extractActionPlan,
  extractQuestions,
  parseModelJson,
  repairAndExtractActionPlan,
  repairJson,
  repairRequest,
  spliceRepair,
  stripProtocolBlocks,
} from "./intent-pipeline";

const PLAN = {
  actions: [
    { id: "create_project", params: { ref: "p", name: "Maths Test Prep", priority: "High" } },
    { id: "create_tasks", params: { projectId: "$p", tasks: [{ title: "Revise AP and GP" }, { title: "Surface area" }] } },
  ],
};

const QUESTIONS = { questions: [{ id: "time", question: "How many days do you have?", options: ["One day", "Three days", "A week"] }] };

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

test("reads a bare {\"actions\": …} object with no tags", () => {
  assert.equal(extractActionPlan(`Sure.\n${JSON.stringify(PLAN)}`)?.length, 2);
});

test("a normal answer has no plan, and odd input never throws", () => {
  assert.equal(extractActionPlan("An arithmetic progression adds the same number each time."), null);
  assert.equal(extractActionPlan(""), null);
  assert.equal(extractActionPlan("[AI_ACTION_PLAN]{not json"), null);
  assert.equal(repairAndExtractActionPlan(undefined as unknown as string), null);
  assert.deepEqual(analyseReply("Just talking."), { plan: null, questions: null, problem: null });
});

test("apostrophes inside text no longer break a plan", () => {
  const plan = { actions: [{ id: "create_task", params: { title: "Revise Euclid's lemma", description: "Don't skip the 'converse' part" } }] };
  const reply = `[AI_ACTION_PLAN]${JSON.stringify(plan)}[/AI_ACTION_PLAN]`;
  const actions = extractActionPlan(reply);
  assert.equal(actions?.[0].params.title, "Revise Euclid's lemma");
  assert.equal(actions?.[0].params.description, "Don't skip the 'converse' part");
});

test("the usual JSON slips are repaired: comments, trailing commas, single quotes, raw line breaks", () => {
  const sloppy = `[AI_ACTION_PLAN]{
    // a comment
    actions: [
      {'id': 'create_task', 'params': {'title': 'Read chapter 2', 'description': 'Line one
line two', priority: 'High',},},
    ],
  }[/AI_ACTION_PLAN]`;
  const actions = extractActionPlan(sloppy);
  assert.equal(actions?.length, 1);
  assert.equal(actions?.[0].params.priority, "High");
  assert.equal(actions?.[0].params.title, "Read chapter 2");
  assert.match(String(actions?.[0].params.description), /Line one\nline two/);
  assert.deepEqual(parseModelJson("{'a': True, 'b': None}"), { a: true, b: null });
  assert.equal(JSON.parse(repairJson("{'a': 'it\\'s'}")).a, "it's");
});

test("names a model might use for an action are mapped to the real one", () => {
  const reply = `[AI_ACTION_PLAN]{"actions":[{"id":"add-task","params":{"title":"Read chapter 2"}}]}[/AI_ACTION_PLAN]`;
  assert.equal(extractActionPlan(reply)?.[0].id, "create_task");
});

test("a plan that is cut off is reported as a problem the model can fix, not silently dropped", () => {
  const cut = `Here is the plan.\n[AI_ACTION_PLAN]{"actions":[{"id":"create_tasks","params":{"tasks":[{"title":"One"},{"title":"Tw`;
  const analysis = analyseReply(cut);
  assert.equal(analysis.plan, null);
  assert.match(analysis.problem ?? "", /not valid JSON|cut off/i);
});

test("a made-up id is reported as a problem", () => {
  const reply = `[AI_ACTION_PLAN]{"actions":[{"id":"complete_task","params":{"taskId":"task-1"}}]}[/AI_ACTION_PLAN]`;
  const analysis = analyseReply(reply);
  assert.equal(analysis.plan, null);
  assert.match(analysis.problem ?? "", /snapshot|id/i);
});

test("an action Folio does not have is reported as a problem", () => {
  const reply = `[AI_ACTION_PLAN]{"actions":[{"id":"launch_rocket","params":{}}]}[/AI_ACTION_PLAN]`;
  assert.match(analyseReply(reply).problem ?? "", /not one of Folio AI/);
});

test("long text is shortened instead of throwing the whole plan away", () => {
  const long = "x".repeat(900);
  const reply = `[AI_ACTION_PLAN]{"actions":[{"id":"create_task","params":{"title":"${long}","description":"${"y".repeat(9000)}"}}]}[/AI_ACTION_PLAN]`;
  const actions = extractActionPlan(reply);
  assert.ok(actions);
  assert.ok(String(actions?.[0].params.title).length <= 200);
});

test("questions are read with their options", () => {
  const reply = `I need one thing first.\n[AI_QUESTIONS]${JSON.stringify(QUESTIONS)}[/AI_QUESTIONS]`;
  const questions = extractQuestions(reply);
  assert.equal(questions?.length, 1);
  assert.deepEqual(questions?.[0].options, ["One day", "Three days", "A week"]);
  assert.equal(questions?.[0].multiple, false);
  assert.equal(analyseReply(reply).plan, null);
});

test("questions win over a plan in the same reply: the answers have to come first", () => {
  const reply = `[AI_QUESTIONS]${JSON.stringify(QUESTIONS)}[/AI_QUESTIONS]\n[AI_ACTION_PLAN]${JSON.stringify(PLAN)}[/AI_ACTION_PLAN]`;
  const analysis = analyseReply(reply);
  assert.ok(analysis.questions);
  assert.equal(analysis.plan, null);
});

test("a question with one option, or too many questions, is a problem", () => {
  const one = `[AI_QUESTIONS]{"questions":[{"question":"Which?","options":["Only"]}]}[/AI_QUESTIONS]`;
  assert.match(analyseReply(one).problem ?? "", /at least 2/);
  const many = { questions: Array.from({ length: 6 }, (_, index) => ({ question: `Question ${index}?`, options: ["a", "b"] })) };
  assert.match(analyseReply(`[AI_QUESTIONS]${JSON.stringify(many)}[/AI_QUESTIONS]`).problem ?? "", /at most 4/);
});

test("the person never sees the blocks", () => {
  const withPlan = `Here is what I will do.\n\n[AI_ACTION_PLAN]${JSON.stringify(PLAN)}[/AI_ACTION_PLAN]`;
  assert.equal(stripProtocolBlocks(withPlan), "Here is what I will do.");
  const withQuestions = `One question.\n[AI_QUESTIONS]${JSON.stringify(QUESTIONS)}[/AI_QUESTIONS]`;
  assert.equal(stripProtocolBlocks(withQuestions), "One question.");
  // still being written
  assert.equal(stripProtocolBlocks('Working on it.\n[AI_ACTION_PLAN]{"actions":[{"id":"create_'), "Working on it.");
  // a plan the model wrote without tags, inside a fence that holds a bare object
  const fenced = `Plan:\n\`\`\`json\n${JSON.stringify(PLAN)}\n\`\`\`\nDone.`;
  const stripped = stripProtocolBlocks(fenced);
  assert.ok(!stripped.includes("create_project"));
  assert.match(stripped, /Plan:/);
  assert.match(stripped, /Done\./);
});

test("asking the model to fix a block, and putting the fixed block back", () => {
  const request = repairRequest("The action plan is not valid JSON.");
  assert.match(request, /not valid JSON/);
  assert.match(request, /\[AI_ACTION_PLAN\]/);
  const original = `I will set it up.\n[AI_ACTION_PLAN]{"actions":[{"id":"create_t`;
  const fixedReply = `[AI_ACTION_PLAN]${JSON.stringify(PLAN)}[/AI_ACTION_PLAN]`;
  const block = blockFromRepair(fixedReply);
  assert.ok(block);
  const merged = spliceRepair(original, block ?? "");
  assert.ok(merged.startsWith("I will set it up."));
  assert.equal(extractActionPlan(merged)?.length, 2);
  assert.equal(analyseReply(merged).problem, null);
  assert.equal(blockFromRepair("Sorry, I cannot do that."), null);
});

test("a repair reply that only has a fenced plan is still accepted", () => {
  const block = blockFromRepair(`\`\`\`json\n${JSON.stringify(PLAN)}\n\`\`\``);
  assert.ok(block);
  assert.equal(extractActionPlan(block ?? "")?.length, 2);
});

test("plan-local references to earlier steps are accepted", () => {
  const reply = `[AI_ACTION_PLAN]${JSON.stringify({ actions: [
    { id: "create_project", params: { ref: "orion", name: "Orion" } },
    { id: "create_milestones", params: { projectId: "$orion", milestones: [{ ref: "m1", title: "Research" }] } },
    { id: "create_tasks", params: { projectId: "$orion", tasks: [{ title: "Interview users", milestoneId: "$m1", subtasks: ["Write questions"] }] } },
  ] })}[/AI_ACTION_PLAN]`;
  const actions = extractActionPlan(reply);
  assert.equal(actions?.length, 3);
  const tasks = actions?.[2].params.tasks as { milestoneId: string; subtasks: string[] }[];
  assert.equal(tasks[0].milestoneId, "$m1");
  assert.deepEqual(tasks[0].subtasks, ["Write questions"]);
});
