import test from "node:test";
import assert from "node:assert/strict";
import { apiKeyProblem, cleanApiKey, cleanModelId, detectKeyProvider, maskedKey } from "@/lib/folio-ai/key-rules";

test("copied spaces and quotes are removed from a key", () => {
  assert.equal(cleanApiKey("  AIzaSyABC123  \n"), "AIzaSyABC123");
  assert.equal(cleanApiKey('"sk-abc12345"'), "sk-abc12345");
});

test("keys of other providers are recognised by their well-known start", () => {
  assert.equal(detectKeyProvider("sk-ant-api03-abcdef"), "anthropic");
  assert.equal(detectKeyProvider("sk-or-v1-abcdef"), "openrouter");
  assert.equal(detectKeyProvider("AIzaSyabcdef"), "google");
  assert.equal(detectKeyProvider("sk-proj-abcdef"), null);
  assert.equal(detectKeyProvider("something-else-entirely"), null);
});

test("a good key for the chosen provider has no problem", () => {
  assert.equal(apiKeyProblem("google", "AIzaSyDexample1234567890abcdefghij"), null);
  assert.equal(apiKeyProblem("openai", "sk-proj-abcdefghijklmnop"), null);
  assert.equal(apiKeyProblem("anthropic", "sk-ant-api03-abcdefghijklmnop"), null);
  // A key in a format we do not know is left for the provider to judge.
  assert.equal(apiKeyProblem("google", "NEWFORMAT-abcdefghijklmnopqrstuv"), null);
});

test("problems are explained in plain English", () => {
  assert.match(apiKeyProblem("google", "")!, /Enter the API key/);
  assert.match(apiKeyProblem("google", "AIza short")!, /space or line break/);
  assert.match(apiKeyProblem("google", "AIzaÀabcdefghijkl")!, /not allowed/);
  assert.match(apiKeyProblem("google", "x".repeat(600))!, /too long/);
  assert.match(apiKeyProblem("google", "sk-ant-api03-abcdefghijklmnop")!, /looks like an Anthropic key.*Google AI Studio is selected.*paste a Google AI Studio key/);
  assert.match(apiKeyProblem("openai", "AIzaSyDexample1234567890abcdefghij")!, /looks like a Google AI Studio key.*paste an OpenAI key/);
});

test("a saved key is only ever shown as its last four characters", () => {
  assert.equal(maskedKey("ab12"), "••••••••ab12");
});

test("model names keep to the characters real model ids use", () => {
  assert.equal(cleanModelId("  gemini-3.5-flash-lite ", "x"), "gemini-3.5-flash-lite");
  assert.equal(cleanModelId("openai/gpt-4o-mini", "x"), "openai/gpt-4o-mini");
  assert.equal(cleanModelId("claude-sonnet-5-5", "x"), "claude-sonnet-5-5");
  assert.equal(cleanModelId("bad model; drop table", "fallback"), "fallback");
  assert.equal(cleanModelId("", "fallback"), "fallback");
  assert.equal(cleanModelId(42, "fallback"), "fallback");
});
