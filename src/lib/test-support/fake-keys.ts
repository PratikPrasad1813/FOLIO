/**
 * Test-only. Fake API keys are put together when a test runs, so no text shaped like a real key sits in
 * the source code for secret scanners (GitHub secret scanning, for example) to flag. None of these are real keys.
 */
const join = (...parts: string[]) => parts.join("");

export const fakeKeys = {
  google: (tail = "ExampleNotARealKey1234567890abcde") => join("AI", "za", "Sy", tail),
  anthropic: (tail = "abcdefghijklmnop") => join("sk", "-ant-", "api03-", tail),
  openrouter: (tail = "abcdefghijklmnop") => join("sk", "-or-", "v1-", tail),
  openai: (tail = "abcdefghijklmnop") => join("sk", "-proj-", tail),
};
