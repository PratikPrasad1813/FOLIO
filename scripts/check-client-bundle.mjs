#!/usr/bin/env node
/**
 * scripts/check-client-bundle.mjs — runs at the end of `npm run build`.
 *
 * WHY: in V1.8 and earlier the production build left the code that reads Folio AI's
 * replies out of the browser bundle (a circular import the build tool could not
 * follow). Everything looked fine in `next dev`, but in production every reply
 * crashed the chat after it arrived. This check opens the finished browser bundle and
 * fails the build, loudly and early, if that code (or any other piece the chat cannot
 * work without) is missing — so a broken build never reaches Render or the desktop installer.
 *
 * Usage: node scripts/check-client-bundle.mjs [folder-with-built-js]
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const requested = process.argv[2] ? [resolve(process.argv[2])] : [join(root, ".next", "static"), join(root, "out", "_next", "static")];
const folders = requested.filter(existsSync);

/** Text that only exists inside the code the chat needs, with what that code does. */
const REQUIRED = [
  { text: "The questions block is not valid JSON", what: "reads the AI's reply, its action plans and its questions (intent pipeline)" },
  { text: "[AI_ACTION_PLAN]", what: "recognises the action plan in an AI reply" },
  { text: "Folio AI generation requires an active Folio AI task", what: "sends a message to the AI provider (BYOK provider)" },
  { text: "Saving response", what: "saves a finished reply (task manager)" },
];

function* jsFiles(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const info = statSync(path);
    if (info.isDirectory()) yield* jsFiles(path);
    else if (name.endsWith(".js")) yield path;
  }
}

if (!folders.length) {
  console.error("[check-bundle] Could not find the built browser files (.next/static or out/_next/static). Did the build finish?");
  process.exit(1);
}

const missing = new Set(REQUIRED.map(item => item.text));
for (const folder of folders) {
  for (const file of jsFiles(folder)) {
    if (!missing.size) break;
    const content = readFileSync(file, "utf8");
    for (const text of [...missing]) if (content.includes(text)) missing.delete(text);
  }
}

if (missing.size) {
  console.error("\n[check-bundle] The browser bundle is missing code Folio AI needs, so this build would fail in production:");
  for (const item of REQUIRED) if (missing.has(item.text)) console.error(`  - missing: ${item.what}`);
  console.error("\nThis usually means two files import each other (a circular import) or a file is loaded with require().");
  console.error("Fix that import, then run the build again.\n");
  process.exit(1);
}
console.log(`[check-bundle] OK — Folio AI's browser code is in the bundle (${REQUIRED.length} checks).`);
