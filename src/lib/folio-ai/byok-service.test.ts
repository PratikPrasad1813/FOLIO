import test from "node:test";
import assert from "node:assert/strict";
import { openAIChatLimits } from "@/lib/folio-ai/byok-service";

/**
 * Gemini 3 and 4 think before answering and Google counts that thinking toward the length
 * limit, so Gemini gets a bigger limit and a lighter thinking level. Other providers
 * keep the normal limit.
 */
test("Google gets more room and a light thinking level", () => {
  assert.deepEqual(openAIChatLimits("google", 1024), { max_tokens: 4096, reasoning_effort: "low" });
  assert.deepEqual(openAIChatLimits("google", 2000), { max_tokens: 8000, reasoning_effort: "low" });
});

test("the thinking option can be left out for a model that refuses it", () => {
  assert.deepEqual(openAIChatLimits("google", 1024, false), { max_tokens: 4096 });
});

test("other providers keep the normal limit and no thinking option", () => {
  assert.deepEqual(openAIChatLimits("openai", 1024), { max_completion_tokens: 1024 });
  assert.deepEqual(openAIChatLimits("openrouter", 100), { max_completion_tokens: 256 });
});
