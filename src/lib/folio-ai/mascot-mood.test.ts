import test from "node:test";
import assert from "node:assert/strict";
import { AI_AVATAR_STATES, AI_POKE_MOODS } from "@/lib/folio-ai/mascot-states";
import {
  daypartFor, deriveMood, moodForStyle, nextPokeMood, reactionToPlan, reactionToTask,
  type MoodInput,
} from "@/lib/folio-ai/mascot-mood";

const calm: MoodInput = {
  reaction: null, generating: false, replying: false, runningPlan: false,
  connection: "ready", draftLength: 0, maxInputCharacters: 4000, daypart: "day",
};
const mood = (patch: Partial<MoodInput>) => deriveMood({ ...calm, ...patch });

test("working states beat everything else", () => {
  assert.equal(mood({ runningPlan: true, reaction: "happy", generating: true }), "processing");
  assert.equal(mood({ generating: true, reaction: "sad", draftLength: 10 }), "thinking");
  assert.equal(mood({ generating: true, replying: true }), "responding");
});

test("a reaction shows once the work has stopped", () => {
  assert.equal(mood({ reaction: "excited", draftLength: 5, daypart: "night" }), "excited");
});

test("connection problems show before typing and the time of day", () => {
  assert.equal(mood({ connection: "error", draftLength: 5 }), "error");
  assert.equal(mood({ connection: "loading" }), "curious");
});

test("typing changes the mood with the length of the message", () => {
  assert.equal(mood({ draftLength: 12 }), "listening");
  assert.equal(mood({ draftLength: 400 }), "focused");
  assert.equal(mood({ draftLength: 3999 }), "focused");
  assert.equal(mood({ draftLength: 4000 }), "surprised");
});

test("when nothing is happening the time of day sets the mood", () => {
  assert.equal(mood({ daypart: "morning" }), "happy");
  assert.equal(mood({ daypart: "day" }), "idle");
  assert.equal(mood({ daypart: "evening" }), "calm");
  assert.equal(mood({ daypart: "night" }), "sleepy");
});

test("dayparts cover all 24 hours", () => {
  const expected: Record<number, string> = { 0: "night", 4: "night", 5: "morning", 10: "morning", 11: "day", 17: "day", 18: "evening", 21: "evening", 22: "night", 23: "night" };
  for (const [hour, part] of Object.entries(expected)) assert.equal(daypartFor(Number(hour)), part);
});

test("task and plan reactions", () => {
  assert.equal(reactionToTask("completed", false), "happy");
  assert.equal(reactionToTask("waiting", true), "wink");
  assert.equal(reactionToTask("waiting", false), "happy");
  assert.equal(reactionToTask("failed", false), "sad");
  assert.equal(reactionToTask("cancelled", false), "surprised");
  assert.equal(reactionToTask("running", false), null);
  assert.equal(reactionToPlan(3, 3), "excited");
  assert.equal(reactionToPlan(1, 3), "confused");
  assert.equal(reactionToPlan(0, 3), "sad");
});

test("every style has a mood and every poke mood is a real state", () => {
  for (const style of ["professional", "friendly", "concise", "motivational", "calm"] as const) {
    assert.ok(AI_AVATAR_STATES.includes(moodForStyle(style)));
  }
  for (const poke of AI_POKE_MOODS) assert.ok(AI_AVATAR_STATES.includes(poke));
});

test("a poke never repeats the last mood", () => {
  for (const last of AI_POKE_MOODS) {
    for (const random of [0, 0.34, 0.67, 0.999]) {
      assert.notEqual(nextPokeMood(AI_POKE_MOODS, last, random), last);
    }
  }
  assert.ok(AI_POKE_MOODS.includes(nextPokeMood(AI_POKE_MOODS, null, 0.5)));
});

test("the list of states has no duplicates", () => {
  assert.equal(new Set(AI_AVATAR_STATES).size, AI_AVATAR_STATES.length);
  assert.equal(AI_AVATAR_STATES.length, 18);
});
