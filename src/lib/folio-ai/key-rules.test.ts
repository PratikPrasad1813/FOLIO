import test from "node:test";
import assert from "node:assert/strict";
import { apiKeyProblem, cleanApiKey, cleanModelId, detectKeyProvider, maskedKey } from "@/lib/folio-ai/key-rules";
import { fakeKeys } from "@/lib/test-support/fake-keys";

test("copied spaces and quotes are removed from a key", () => {
  assert.equal(cleanApiKey(`  ${fakeKeys.google("ABC123")}  \n`), fakeKeys.google("ABC123"));
  assert.equal(cleanApiKey('"sk-abc12345"'), "sk-abc12345");
});

test("keys of other providers are recognised by their well-known start", () => {
  assert.equal(detectKeyProvider(fakeKeys.anthropic("abcdef")), "anthropic");
  assert.equal(detectKeyProvider(fakeKeys.openrouter("abcdef")), "openrouter");
  assert.equal(detectKeyProvider(fakeKeys.google("abcdef")), "google");
  assert.equal(detectKeyProvider(fakeKeys.openai("abcdef")), null);
  assert.equal(detectKeyProvider("something-else-entirely"), null);
});

test("a good key for the chosen provider has no problem", () => {
  assert.equal(apiKeyProblem("google", fakeKeys.google()), null);
  assert.equal(apiKeyProblem("openai", fakeKeys.openai()), null);
  assert.equal(apiKeyProblem("anthropic", fakeKeys.anthropic()), null);
  // A key in a format we do not know is left for the provider to judge.
  assert.equal(apiKeyProblem("google", "NEWFORMAT-abcdefghijklmnopqrstuv"), null);
});

test("problems are explained in plain English", () => {
  assert.match(apiKeyProblem("google", "")!, /Enter the API key/);
  assert.match(apiKeyProblem("google", `${fakeKeys.google("")} short`)!, /space or line break/);
  assert.match(apiKeyProblem("google", `${fakeKeys.google("")}Àabcdefghijkl`)!, /not allowed/);
  assert.match(apiKeyProblem("google", "x".repeat(600))!, /too long/);
  assert.match(apiKeyProblem("google", fakeKeys.anthropic())!, /looks like an Anthropic key.*Google AI Studio is selected.*paste a Google AI Studio key/);
  assert.match(apiKeyProblem("openai", fakeKeys.google())!, /looks like a Google AI Studio key.*paste an OpenAI key/);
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
