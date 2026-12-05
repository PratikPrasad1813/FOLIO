import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_DESKTOP_API_BASE, isRetiredApiBase, normaliseApiBase, resolveApiBase } from "./api-base";

const OLD = "https://folio-management-studio.onrender.com";

test("the built-in address is the current deployment, not the retired Render one", () => {
  assert.equal(DEFAULT_DESKTOP_API_BASE, "https://folio-management-studio.vercel.app");
  assert.equal(isRetiredApiBase(DEFAULT_DESKTOP_API_BASE), false);
  assert.equal(resolveApiBase({}), DEFAULT_DESKTOP_API_BASE);
});

test("a saved or built-in address that names the old Render host is ignored", () => {
  assert.equal(resolveApiBase({ stored: OLD }), DEFAULT_DESKTOP_API_BASE);
  assert.equal(resolveApiBase({ stored: `${OLD}/` }), DEFAULT_DESKTOP_API_BASE);
  assert.equal(resolveApiBase({ built: OLD }), DEFAULT_DESKTOP_API_BASE);
  assert.equal(resolveApiBase({ stored: OLD, built: "https://folio.example.com" }), "https://folio.example.com");
});

test("a saved address wins over the built-in one, which wins over localhost", () => {
  assert.equal(resolveApiBase({ stored: "https://mine.example.com/", built: "https://built.example.com" }), "https://mine.example.com");
  assert.equal(resolveApiBase({ built: "https://built.example.com", localOrigin: "http://localhost:3000" }), "https://built.example.com");
  assert.equal(resolveApiBase({ localOrigin: "http://localhost:3000" }), "http://localhost:3000");
});

test("empty and malformed values fall through instead of throwing", () => {
  assert.equal(resolveApiBase({ stored: "", built: "not a url", localOrigin: null }), DEFAULT_DESKTOP_API_BASE);
  assert.equal(resolveApiBase({ stored: "ftp://example.com" }), DEFAULT_DESKTOP_API_BASE);
  assert.equal(normaliseApiBase("  https://a.example.com/path/ "), "https://a.example.com");
  assert.equal(isRetiredApiBase("nonsense"), false);
});
