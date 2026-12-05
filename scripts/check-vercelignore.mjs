// Fails if .vercelignore would hide any file the website needs from a Vercel deploy.
// Only the desktop shell (src-tauri/), the desktop installer helpers (desktop/), GitHub's own
// settings (.github/) and .zip files may be left out of the upload.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

if (!existsSync(".vercelignore")) {
  console.log("No .vercelignore, so nothing is hidden from Vercel.");
  process.exit(0);
}

const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\0").filter(Boolean);
let output = "";
try {
  output = execFileSync("git", ["-c", "core.excludesFile=.vercelignore", "check-ignore", "--no-index", "--stdin", "-z"], {
    input: tracked.join("\0"),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
} catch (error) {
  // git exits with 1 when nothing at all is ignored; that is fine.
  if (error.status !== 1) throw error;
}

const allowed = (file) => file.startsWith("src-tauri/") || file.startsWith("desktop/") || file.startsWith(".github/") || file.endsWith(".zip");
const hidden = output.split("\0").filter(Boolean);
const wrong = hidden.filter((file) => !allowed(file));

if (wrong.length > 0) {
  console.error(`.vercelignore would hide ${wrong.length} file(s) the website needs from Vercel, for example:`);
  for (const file of wrong.slice(0, 10)) console.error(`  ${file}`);
  console.error('Start each line with "/" so it only matches at the top of the repository (for example "/desktop/").');
  process.exit(1);
}
console.log(`.vercelignore hides ${hidden.length} desktop-only file(s) and nothing the website needs.`);
