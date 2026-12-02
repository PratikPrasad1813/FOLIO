import test from "node:test";
import assert from "node:assert/strict";
import { openAIChatLimits } from "@/lib/folio-ai/byok-service";

/**
 * Models that think before answering (Gemini 3 and 4, GPT-5 and the o-series) have the
 * thinking counted toward the length limit, so they get a bigger limit and a lighter
 * thinking level. Everyone else keeps the normal limit.
 */
test("Google gets more room and a light thinking level", () => {
  assert.deepEqual(openAIChatLimits("google", "gemini-3.5-flash-lite", 1024), { max_tokens: 4096, reasoning_effort: "low" });
  assert.deepEqual(openAIChatLimits("google", "gemini-3.5-flash-lite", 2000), { max_tokens: 8000, reasoning_effort: "low" });
});

test("the thinking option can be left out for a model that refuses it", () => {
  assert.deepEqual(openAIChatLimits("google", "gemini-3.5-flash-lite", 1024, false), { max_tokens: 4096 });
  assert.deepEqual(openAIChatLimits("openai", "gpt-5-mini", 1024, false), { max_completion_tokens: 4096 });
});

test("OpenAI's thinking models get the same treatment as Gemini", () => {
  assert.deepEqual(openAIChatLimits("openai", "gpt-5-mini", 1024), { max_completion_tokens: 4096, reasoning_effort: "low" });
  assert.deepEqual(openAIChatLimits("openai", "o4-mini", 1024), { max_completion_tokens: 4096, reasoning_effort: "low" });
});

test("ordinary OpenAI models keep the normal limit and no thinking option", () => {
  assert.deepEqual(openAIChatLimits("openai", "gpt-4o-mini", 1024), { max_completion_tokens: 1024 });
  assert.deepEqual(openAIChatLimits("openai", "gpt-4o", 100), { max_completion_tokens: 256 });
});

test("OpenRouter uses the limit name OpenRouter documents and never a thinking option", () => {
  assert.deepEqual(openAIChatLimits("openrouter", "openai/gpt-4o-mini", 1024), { max_tokens: 2048 });
  assert.deepEqual(openAIChatLimits("openrouter", "openai/gpt-5-mini", 100), { max_tokens: 2048 });
});
