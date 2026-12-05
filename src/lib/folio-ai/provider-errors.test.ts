import test from "node:test";
import assert from "node:assert/strict";
import { explainProviderError, redactSecrets } from "@/lib/folio-ai/provider-errors";
import { fakeKeys } from "@/lib/test-support/fake-keys";

const KEY = fakeKeys.google();
const explain = (provider: Parameters<typeof explainProviderError>[0], error: unknown, model = "m-1") => explainProviderError(provider, model, error, [KEY]);

test("a rejected key is explained for every provider", () => {
  assert.equal(explain("google", { status: 400, message: `400 [{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT"}}]` }).code, "provider_auth_error");
  assert.equal(explain("openai", { status: 401, message: "401 Incorrect API key provided: sk-proj-****" }).code, "provider_auth_error");
  assert.equal(explain("anthropic", { status: 401, message: "401 invalid x-api-key" }).code, "provider_auth_error");
  assert.equal(explain("openrouter", { status: 401, message: "401 No auth credentials found" }).code, "provider_auth_error");
  assert.match(explain("google", { status: 401, message: "401" }).message, /did not accept this API key.*it is a Google AI Studio key/);
  assert.match(explain("openai", { status: 401, message: "401" }).message, /it is an OpenAI key/);
});

test("an unknown model points to Refresh list", () => {
  const result = explain("google", { status: 404, message: "404 models/gemini-9 is not found for API version v1beta" }, "gemini-9");
  assert.equal(result.code, "provider_model_missing");
  assert.match(result.message, /“gemini-9”/);
  assert.match(result.message, /Refresh list/);
});

test("quota, rate limits, billing and outages each have their own message", () => {
  assert.equal(explain("google", { status: 429, message: "429 RESOURCE_EXHAUSTED: You exceeded your current quota" }).code, "provider_quota");
  assert.equal(explain("anthropic", { status: 429, message: "429 rate_limit_error" }).code, "provider_rate_limited");
  assert.equal(explain("openrouter", { status: 402, message: "402 Insufficient credits" }).code, "provider_billing");
  assert.equal(explain("anthropic", { status: 529, message: "529 overloaded_error" }).code, "provider_unavailable");
  assert.equal(explain("openai", { status: 503, message: "503 Service Unavailable" }).code, "provider_unavailable");
});

test("network trouble and timeouts are described as such", () => {
  assert.equal(explain("openai", { name: "APIConnectionError", message: "Connection error." }).code, "provider_unreachable");
  assert.equal(explain("google", { code: "ENOTFOUND", message: "getaddrinfo ENOTFOUND" }).code, "provider_unreachable");
  assert.equal(explain("google", { name: "APIConnectionTimeoutError", message: "Request timed out." }).code, "provider_timeout");
  assert.equal(explain("google", { status: 504, message: "504" }).status, 504);
});

test("a region block and a too-long chat are recognised", () => {
  assert.equal(explain("google", { status: 400, message: "400 User location is not supported for the API use." }).code, "provider_region");
  assert.equal(explain("openai", { status: 400, message: "400 This model's maximum context length is 8192 tokens" }).code, "provider_too_long");
});

test("a request the provider refused may be retried without the thinking option", () => {
  const result = explain("google", { status: 400, message: "400 Unknown name \"reasoning_effort\": Cannot find field." });
  assert.equal(result.code, "provider_bad_request");
  assert.equal(result.retryableWithoutReasoning, true);
  assert.equal(explain("google", { status: 400, message: "400 API key not valid" }).retryableWithoutReasoning, false);
});

test("what the provider said is included, shortened, and never contains a key", () => {
  const result = explain("google", { status: 500, message: `500 something broke for ${KEY} ${"x".repeat(400)}` });
  assert.ok(!result.message.includes(KEY));
  assert.ok(!result.detail.includes("AIza"));
  assert.ok(result.message.length <= 480);
  assert.match(result.message, /Google AI Studio said/);
});

test("redactSecrets removes keys in any of the usual shapes", () => {
  const text = `a ${fakeKeys.anthropic("abcdefghijklmnopqrstuv")} b ${fakeKeys.openrouter("abcdefghijklmnopqrstuv")} c ${fakeKeys.google("abcdefghijklmnopqrstuv")} d Bearer abcdefghijklmnop1234 e mine-secret-key`;
  const clean = redactSecrets(text, ["mine-secret-key"]);
  assert.ok(!/sk-ant|sk-or|AIza|abcdefghijklmnop1234|mine-secret/.test(clean), clean);
});
