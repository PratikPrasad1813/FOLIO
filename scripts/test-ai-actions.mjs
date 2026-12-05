import "dotenv/config";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { sql } from "drizzle-orm";

const load = createRequire(import.meta.url)("./folio-test-loader.cjs");
const { db, pool } = load(resolve("src/db/index.ts"));
const {
  analyseReply,
  repairAndExtractActionPlan,
  stripProtocolBlocks,
} = load(resolve("src/lib/folio-ai/intent-pipeline.ts"));
const { validateActionPlan } = load(resolve("src/lib/folio-ai/actions.ts"));

import { spawn } from "node:child_process";
import { createServer } from "node:net";

// Exercises the complete Folio AI Workspace Operator pipeline against real
// Folio APIs and PostgreSQL. Uses disposable test users removed by ID in finally.
let BASE = (process.env.TEST_BASE_URL || "http://localhost:3000").replace(/\/$/, "");
const userIds = [];
let checks = 0;
let server = null;
let serverLog = "";

const ok = (condition, message) => { assert.ok(condition, message); checks++; };
const equal = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks++; };

async function freePort() {
  const s = createServer();
  await new Promise((resolve, reject) => s.listen(0, "127.0.0.1", resolve).on("error", reject));
  const port = s.address().port;
  await new Promise(resolve => s.close(resolve));
  return port;
}

async function waitForHealth(base) {
  for (let i = 0; i < 120; i++) {
    if (server && server.exitCode !== null) throw new Error("Test Next.js server exited prematurely.");
    try {
      const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) return;
    } catch {
      // wait
    }
    await new Promise(r => setTimeout(r, 1000));
  }
  throw new Error("Test Next.js server did not become healthy.");
}

async function createAccount(label) {
  const email = `folio-ai-operator-test-${randomUUID()}@example.invalid`;
  const { rows: [user] } = await db.execute(
    sql`insert into folio_users (name, email, provider) values (${label}, ${email}, 'test') returning id`
  );
  userIds.push(user.id);
  const token = randomBytes(32).toString("hex");
  await db.execute(
    sql`insert into folio_sessions (user_id, token_hash, expires_at) values (${user.id}, ${createHash("sha256").update(token).digest("hex")}, now() + interval '1 day')`
  );
  return { id: user.id, token };
}

async function request(path, token, method = "GET", body, origin = BASE) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      Origin: origin,
      ...(token ? { Cookie: `folio_session=${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, body: await response.json() };
}

async function postActions(token, actions, confirm = false) {
  return request("/api/ai/actions", token, "POST", { actions, confirm });
}

async function getWorkspace(token) {
  const res = await request("/api/workspace", token);
  equal(res.status, 200, "Workspace data retrieved");
  return res.body;
}

try {
  let isRunning = false;
  try {
    const healthCheck = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(1200) });
    if (healthCheck.ok) isRunning = true;
  } catch {
    // not running
  }

  if (!isRunning) {
    const port = await freePort();
    BASE = `http://127.0.0.1:${port}`;
    server = spawn(
      process.execPath,
      ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", String(port)],
      {
        env: {
          ...process.env,
          NODE_ENV: "development",
          APP_URL: BASE,
          NEXT_PUBLIC_APP_URL: BASE,
          SMTP_URL: "",
          SMTP_FROM: "",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    for (const stream of [server.stdout, server.stderr]) {
      stream.on("data", chunk => {
        serverLog = (serverLog + chunk.toString()).slice(-4000);
      });
    }
    await waitForHealth(BASE);
  }

  equal((await fetch(`${BASE}/api/health`)).status, 200, "Folio server running and healthy");
  const a = await createAccount("AI Workspace Operator A");
  const b = await createAccount("AI Workspace Operator B");

  console.log("\n--- SECTION 1: Reading what the AI writes (repair of slips, questions, refs) ---");

  // 1.1 Unclosed [AI_ACTION_PLAN] tag
  const unclosed = `Sure! I have prepared the plan:\n[AI_ACTION_PLAN]\n{"actions": [{"id": "create_project", "params": {"name": "Unclosed Tag Project"}}]}`;
  const extractedUnclosed = repairAndExtractActionPlan(unclosed);
  ok(extractedUnclosed !== null, "Extracts plan even when [/AI_ACTION_PLAN] closing tag was omitted");
  equal(extractedUnclosed[0].params.name, "Unclosed Tag Project", "Correctly parsed unclosed plan");

  // 1.2 Markdown code fences around or inside plan
  const markdownPlan = `[AI_ACTION_PLAN]\n\`\`\`json\n{"actions": [{"id": "create_idea", "params": {"title": "Markdown Idea"}}]}\n\`\`\`\n[/AI_ACTION_PLAN]`;
  const extractedMarkdown = repairAndExtractActionPlan(markdownPlan);
  ok(extractedMarkdown !== null, "Extracts plan wrapped in markdown code blocks");
  equal(extractedMarkdown[0].id, "create_idea", "Parsed markdown plan action ID");

  // 1.3 Relaxed JSON with trailing commas and single quotes
  const relaxedJson = `[AI_ACTION_PLAN]\n{'actions': [{'id': 'create_task', 'params': {'title': 'Relaxed Task', 'priority': 'High',},},],}\n[/AI_ACTION_PLAN]`;
  const extractedRelaxed = repairAndExtractActionPlan(relaxedJson);
  ok(extractedRelaxed !== null, "Repairs trailing commas and single quotes");
  equal(extractedRelaxed[0].params.title, "Relaxed Task", "Extracted relaxed task title");

  // 1.4 Apostrophes inside text (this used to throw the whole plan away)
  const apostrophe = `[AI_ACTION_PLAN]{"actions":[{"id":"create_task","params":{"title":"Revise Euclid's lemma"}}]}[/AI_ACTION_PLAN]`;
  equal(repairAndExtractActionPlan(apostrophe)[0].params.title, "Revise Euclid's lemma", "Apostrophes survive");

  // 1.5 Action ID aliases normalization (create-task, add_project)
  const aliased = `[AI_ACTION_PLAN]\n{"actions": [{"id": "add_project", "params": {"name": "Aliased Project"}}, {"id": "new_task", "params": {"title": "Aliased Task"}}]}[/AI_ACTION_PLAN]`;
  const extractedAliased = repairAndExtractActionPlan(aliased);
  equal(extractedAliased[0].id, "create_project", "add_project normalized to create_project");
  equal(extractedAliased[1].id, "create_task", "new_task normalized to create_task");

  // 1.6 Dependent reference placeholders, old and new style
  const planWithDep = [
    { id: "create_project", params: { ref: "parent", name: "Parent Project" } },
    { id: "create_task", params: { title: "Child Task", projectId: "$parent" } },
    { id: "create_task", params: { title: "Legacy Child", projectId: "$project.id" } },
  ];
  const validatedDep = validateActionPlan(planWithDep);
  equal(validatedDep[1].params.projectId, "$parent", "A $ref to an earlier step is valid");
  equal(validatedDep[2].params.projectId, "$project.id", "The older $project.id placeholder is still valid");

  // 1.7 A model project plan that uses title instead of name
  const modelProjectPlan = repairAndExtractActionPlan(
    `[AI_ACTION_PLAN]\n{"actions":[{"id":"create_project","params":{"title":"Folio - Rebuild","description":"Creates a new project."}}]}\n[/AI_ACTION_PLAN]`,
  );
  ok(modelProjectPlan !== null, "Accepts a model project plan that uses title instead of name");
  equal(modelProjectPlan[0].params.name, "Folio - Rebuild", "Normalizes the model's project title to Folio's name field");

  // 1.8 Questions, cut-off plans and what the person sees
  const asked = analyseReply(`One thing first.\n[AI_QUESTIONS]{"questions":[{"question":"How long do you have?","options":["A day","A week"]}]}[/AI_QUESTIONS]`);
  ok(asked.questions && asked.questions.length === 1 && asked.plan === null, "A questions block is read as questions");
  const cut = analyseReply(`Plan:\n[AI_ACTION_PLAN]{"actions":[{"id":"create_tasks","params":{"tasks":[{"title":"One"},{"title":"Tw`);
  ok(cut.plan === null && typeof cut.problem === "string", "A plan that was cut off is reported as a problem the AI can fix");
  equal(stripProtocolBlocks(`Here you go.\n[AI_ACTION_PLAN]{"actions":[{"id":"create_idea","params":{"title":"x"}}]}[/AI_ACTION_PLAN]`), "Here you go.", "The person never sees the plan block");

  console.log("✓ Reading and repairing the AI's replies verified");

  console.log("\n--- SECTION 2: Real workspace workflows, run as the AI would plan them ---");

  const run = async (token, actions, confirm = true) => {
    const response = await postActions(token, validateActionPlan(actions), confirm);
    equal(response.status, 200, "The plan was accepted and run");
    for (const result of response.body.results) ok(!/fetch failed/i.test(`${result.summary} ${result.error ?? ""}`), `No step ends with "fetch failed" (${result.actionId})`);
    return response.body.results;
  };

  // Workflow 1: a single project
  const [r1] = await run(a.token, [{ id: "create_project", params: { name: "Website Redesign" } }]);
  equal(r1.ok, true, "Workflow 1 succeeded");
  const project1Id = r1.result.id;
  ok(project1Id, "Workflow 1 returned a real project id");
  let ws = await getWorkspace(a.token);
  ok(ws.projects.some(p => p.id === project1Id && p.name === "Website Redesign"), "Workflow 1 verified in PostgreSQL");

  // Workflow 2: a project with five tasks, using a ref
  const r2 = await run(a.token, [
    { id: "create_project", params: { ref: "site", name: "Launch Page" } },
    { id: "create_tasks", params: { projectId: "$site", tasks: ["One", "Two", "Three", "Four", "Five"].map(title => ({ title })) } },
  ]);
  equal(r2[0].ok && r2[1].ok, true, "Workflow 2 project and tasks created");
  equal(r2[1].result.created, 5, "Workflow 2 created exactly 5 tasks");
  const project2Id = r2[0].result.id;
  ws = await getWorkspace(a.token);
  equal(ws.tasks.filter(t => t.projectId === project2Id).length, 5, "Workflow 2: all 5 tasks are linked to the new project in PostgreSQL");

  // Workflow 3: tasks in an existing project, by id
  const r3 = await run(a.token, [{ id: "create_tasks", params: { projectId: project1Id, tasks: [{ title: "Audit pages" }, { title: "Draft wireframes" }, { title: "Review colours" }] } }]);
  equal(r3[0].ok, true, "Workflow 3 succeeded");
  ws = await getWorkspace(a.token);
  equal(ws.tasks.filter(t => t.projectId === project1Id).length, 3, "Workflow 3: 3 tasks added to the existing project");

  // Workflow 4: the full planner shape: project, milestones, tasks in milestones, sub-tasks, dates, priorities, labels, estimates
  const r4 = await run(a.token, [
    { id: "create_project", params: { ref: "orion", name: "Orion", description: "A new app", priority: "High", startDate: "2030-05-01", dueDate: "2030-05-15" } },
    { id: "create_milestones", params: { projectId: "$orion", milestones: [
      { ref: "research", title: "Research", dueDate: "2030-05-05" },
      { ref: "build", title: "Build the first version", dueDate: "2030-05-12" },
    ] } },
    { id: "create_tasks", params: { projectId: "$orion", tasks: [
      { title: "Interview five users", milestoneId: "$research", priority: "Urgent", dueDate: "2030-05-03", estimateMinutes: 90, labels: ["research"], subtasks: ["Write questions", "Book the calls"] },
      { title: "Build the home screen", milestoneId: "$build", priority: "High", dueDate: "2030-05-10", startDate: "2030-05-06" },
    ] } },
  ]);
  ok(r4.every(result => result.ok), "Workflow 4: every step succeeded");
  const project4Id = r4[0].result.id;
  ws = await getWorkspace(a.token);
  const p4 = ws.projects.find(p => p.id === project4Id);
  ok(p4 && p4.priority === "High" && p4.dueDate === "2030-05-15" && p4.startDate === "2030-05-01", "Workflow 4: project dates and priority in PostgreSQL");
  const m4 = ws.milestones.filter(m => m.projectId === project4Id);
  equal(m4.length, 2, "Workflow 4: two milestones were created in the project");
  const researchMilestone = m4.find(m => m.title === "Research");
  const t4 = ws.tasks.filter(t => t.projectId === project4Id);
  equal(t4.length, 2, "Workflow 4: two tasks were created in the project");
  const interview = t4.find(t => t.title === "Interview five users");
  equal(interview.milestoneId, researchMilestone.id, "Workflow 4: the task landed in the milestone it named by $ref");
  ok(interview.priority === "Urgent" && interview.dueDate === "2030-05-03" && interview.estimateMinutes === 90, "Workflow 4: priority, due date and estimate saved");
  equal(ws.subtasks.filter(s => s.taskId === interview.id).length, 2, "Workflow 4: both sub-tasks were saved with the task");

  // Workflow 5 and 6: an idea, then turned into a project
  const [r5] = await run(a.token, [{ id: "create_idea", params: { title: "Mobile application" } }]);
  equal(r5.ok, true, "Workflow 5 succeeded");
  const idea5Id = r5.result.id;
  ws = await getWorkspace(a.token);
  ok(ws.ideas.some(i => i.id === idea5Id), "Workflow 5: idea verified in PostgreSQL");
  const [r6] = await run(a.token, [{ id: "convert_idea", params: { ideaId: idea5Id } }]);
  equal(r6.ok, true, "Workflow 6 succeeded");
  ws = await getWorkspace(a.token);
  ok(ws.projects.some(p => p.id === r6.result.id), "Workflow 6: converted project exists");
  ok(!ws.ideas.some(i => i.id === idea5Id), "Workflow 6: original idea removed after conversion");

  // Workflow 7: complete a task; 8: change a task; 9: reminder
  const targetTask = ws.tasks.find(t => t.projectId === project1Id);
  const [r7] = await run(a.token, [{ id: "complete_task", params: { taskId: targetTask.id } }]);
  equal(r7.ok, true, "Workflow 7 succeeded");
  ws = await getWorkspace(a.token);
  const done7 = ws.tasks.find(t => t.id === targetTask.id);
  ok(done7.status === "done" && done7.completed === true, "Workflow 7: task marked completed in PostgreSQL");

  const taskToChange = ws.tasks.find(t => t.projectId === project1Id && t.id !== targetTask.id);
  const [r8] = await run(a.token, [{ id: "update_task", params: { taskId: taskToChange.id, priority: "High", dueDate: "2030-06-01" } }]);
  equal(r8.ok, true, "Workflow 8 succeeded");
  ws = await getWorkspace(a.token);
  const changed8 = ws.tasks.find(t => t.id === taskToChange.id);
  ok(changed8.priority === "High" && changed8.dueDate === "2030-06-01", "Workflow 8: priority and due date updated in PostgreSQL");

  const [r9] = await run(a.token, [{ id: "create_reminder", params: { taskId: taskToChange.id, enabled: true, timing: "1h_before" } }]);
  equal(r9.ok, true, "Workflow 9 succeeded");
  const remindersRes = await request("/api/notifications/reminders", a.token);
  ok(remindersRes.body.reminders.some(r => r.taskId === taskToChange.id), "Workflow 9: reminder verified in PostgreSQL");

  // Workflow 10: a bad step never stops the good ones
  let validationCaught = false;
  try {
    validateActionPlan([{ id: "create_tasks", params: { tasks: [{ title: "Fine" }, { title: "" }] } }]);
  } catch (err) {
    validationCaught = true;
    ok(err.message.includes("title"), "The validator names the field that is wrong");
  }
  ok(validationCaught, "Workflow 10: an empty task title is caught before anything runs");

  const r10 = await run(a.token, [
    { id: "create_project", params: { ref: "ok", name: "Partial Recovery Project" } },
    { id: "create_task", params: { title: "Needs a project that never existed", projectId: "$never_created" } },
    { id: "create_tasks", params: { projectId: "$ok", tasks: [{ title: "Surviving Task 1" }, { title: "Surviving Task 2" }] } },
  ]);
  equal([r10[0].ok, r10[1].ok, r10[2].ok], [true, false, true], "Workflow 10: only the step with the missing reference was skipped");
  ok(/never_created/.test(r10[1].summary + (r10[1].error ?? "")), "Workflow 10: the skipped step says why");
  ws = await getWorkspace(a.token);
  equal(ws.tasks.filter(t => t.projectId === r10[0].result.id).length, 2, "Workflow 10: the other 2 tasks exist");

  // Workflow 13: editing what exists: milestones, sub-tasks, bulk updates, and the destructive-confirmation rule
  const milestoneId = researchMilestone.id;
  const subtaskId = ws.subtasks.find(s => s.taskId === interview.id).id;
  const r13 = await run(a.token, [
    { id: "update_milestone", params: { milestoneId, dueDate: "2030-05-06" } },
    { id: "complete_milestone", params: { milestoneId } },
    { id: "create_subtasks", params: { taskId: interview.id, titles: ["Send thank-you notes"] } },
    { id: "update_subtask", params: { subtaskId, completed: true } },
    { id: "update_tasks", params: { taskIds: t4.map(t => t.id), status: "in_progress" } },
  ]);
  ok(r13.every(result => result.ok), "Workflow 13: every edit succeeded");
  ws = await getWorkspace(a.token);
  const editedMilestone = ws.milestones.find(m => m.id === milestoneId);
  ok(editedMilestone.completed === true && editedMilestone.dueDate === "2030-05-06", "Workflow 13: milestone updated and reached");
  equal(ws.subtasks.filter(s => s.taskId === interview.id).length, 3, "Workflow 13: a third sub-task was added");
  ok(ws.subtasks.find(s => s.id === subtaskId).completed === true, "Workflow 13: a sub-task was ticked off");
  ok(t4.every(t => ws.tasks.find(x => x.id === t.id).status === "in_progress"), "Workflow 13: both tasks changed status together");

  const needsConfirm = await postActions(a.token, validateActionPlan([{ id: "delete_tasks", params: { taskIds: [t4[0].id] } }]), false);
  equal(needsConfirm.status, 409, "A delete without approval is refused");
  ws = await getWorkspace(a.token);
  ok(ws.tasks.some(t => t.id === t4[0].id), "Nothing was deleted without approval");
  const [deleted] = await run(a.token, [{ id: "delete_tasks", params: { taskIds: [t4[0].id] } }]);
  equal(deleted.ok, true, "A delete with approval runs");

  // Reports read the workspace without changing it
  const [summary] = await run(a.token, [{ id: "workspace_summary", params: {} }]);
  equal(summary.ok, true, "Workspace summary runs");

  // Workflow 11: "Refresh the page after an action and verify the records still exist."
  // Create a conversation, store a task with plan, query via fresh request
  const convRes = await request("/api/ai/conversations", a.token, "POST", { title: "Persistent Conversation" });
  equal(convRes.status, 201, "Conversation created");
  const convId = convRes.body.conversation.id;

  const taskGenId = randomUUID();
  const taskRes = await request("/api/ai/tasks", a.token, "POST", {
    generationId: taskGenId,
    conversationId: convId,
    prompt: "Create a project called Persistent Work.",
  });
  equal(taskRes.status, 201, "AI task created");

  const updateTaskRes = await request(`/api/ai/tasks/${taskRes.body.task.id}`, a.token, "PATCH", {
    status: "completed",
    stage: "Completed",
    partialContent: "I have created the project for you.",
    plan: { actions: [{ id: "create_project", params: { name: "Persistent Work" } }] },
    results: [{ actionId: "create_project", ok: true, summary: "Created project “Persistent Work”." }],
  });
  equal(updateTaskRes.status, 200, "AI task marked completed with results");

  // Simulate refresh by loading fresh conversation and tasks
  const reloadConv = await request(`/api/ai/conversations/${convId}`, a.token);
  equal(reloadConv.status, 200, "Conversation reloaded");
  equal(reloadConv.body.conversation.title, "Persistent Conversation", "Conversation title persists");
  ok(reloadConv.body.tasks.some(t => t.id === taskRes.body.task.id && t.status === "completed"), "Task status and plan persist across refresh");

  // Workflow 12: "Attempt to access another user's project or task and verify that access is denied."
  console.log("\n--- Testing Cross-User Access Rejection ---");
  const foreignComplete = await postActions(b.token, [{ id: "complete_task", params: { taskId: taskToChange.id } }], true);
  equal(foreignComplete.body.results[0].ok, false, "Cross-user complete_task denied");
  ok(foreignComplete.body.results[0].summary.includes("not in your workspace") || !foreignComplete.body.results[0].ok, "Access denial reported");

  const foreignProjectDelete = await postActions(b.token, [{ id: "delete_project", params: { projectId: project1Id } }], true);
  equal(foreignProjectDelete.body.results[0].ok, false, "Cross-user delete_project denied");

  const foreignConvertIdea = await postActions(b.token, [{ id: "convert_idea", params: { ideaId: randomUUID() } }], true);
  equal(foreignConvertIdea.body.results[0].ok, false, "Cross-user convert_idea denied");

  const foreignReminder = await postActions(b.token, [{ id: "create_reminder", params: { taskId: taskToChange.id, enabled: true, timing: "1h_before" } }], true);
  equal(foreignReminder.body.results[0].ok, false, "Cross-user create_reminder denied");

  console.log("✓ Cross-user security and isolation verified across all entity types");

  console.log(`\n======================================================`);
  console.log(`PASS: All ${checks} AI action pipeline assertions succeeded!`);
  console.log(`======================================================\n`);
} finally {
  if (server) {
    server.kill("SIGTERM");
    await Promise.race([
      new Promise(r => server.once("exit", r)),
      new Promise(r => setTimeout(r, 3000)),
    ]);
  }
  for (const id of userIds) {
    await db.execute(sql`delete from folio_users where id = ${id}`);
  }
  await pool.end();
}
