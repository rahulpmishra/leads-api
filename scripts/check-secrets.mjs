// Keeps secrets out of git. No dependencies.
//   node scripts/check-secrets.mjs            everything git could commit right now
//   node scripts/check-secrets.mjs --history  every commit on every branch (run before a push)
//   node scripts/check-secrets.mjs --hook     Claude Code hook: reads the tool call on stdin, exits 2 to block it
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Work from the repo root, wherever the script was started.
process.chdir(fileURLToPath(new URL("..", import.meta.url)));

const PATTERNS = [
  ["Supabase secret key", /sb_secret_[A-Za-z0-9_-]{20,}/],
  ["Supabase legacy JWT key", /eyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}/],
  ["Leads API key", /\blk_[A-Za-z0-9_-]{32}/],
  ["Postgres URL with a password", /postgres(ql)?:\/\/[^\s:@/]+:[^\s@/[<{$]{6,}@/],
  ["Private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
];

// The real values from the local env files, so secrets with no recognisable shape
// (the cron secret, the database password) are caught too. The Supabase URL and project ref aren't
// secret, but they name the database, so they stay out of the repo as well. (Not every *_URL: the
// public LEADS_API_URL belongs in examples.)
const LOCAL_SECRETS = [];
for (const file of [".env.local", ".env"]) {
  if (!existsSync(file)) continue;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (!m || !/SECRET|PASSWORD|KEY|TOKEN|^SUPABASE_URL$|PROJECT_REF/.test(m[1])) continue;
    const value = m[2].trim().replace(/^(['"])(.*)\1$/, "$2");
    if (value.length >= 8) LOCAL_SECRETS.push([`the value of ${m[1]}`, value]);
  }
}

const isEnvFile = (file) => /(^|\/)\.env(\.[^/]*)?$/.test(file) && !file.endsWith(".env.example");
const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 30 });
const findings = new Set();

// Reports where a secret is, never the secret itself: hook output goes back to the AI.
function scanLine(line, where) {
  line = line.replaceAll("\u0000", ""); // a UTF-16 file (PowerShell 5.1's default) is ASCII with NULs between
  for (const [name, value] of LOCAL_SECRETS) if (line.includes(value)) findings.add(`${name} at ${where}`);
  if (line.includes("secret-scan: allow")) return; // false positives only; real values above are never skipped
  for (const [name, pattern] of PATTERNS) if (pattern.test(line)) findings.add(`${name} at ${where}`);
}

// Tracked files plus untracked files that aren't ignored: whatever a `git add` or `git commit -a` could pick up.
function scanWorkingTree() {
  const files = git("ls-files", "--cached", "--others", "--exclude-standard", "-z").split("\0").filter(Boolean);
  for (const file of new Set(files)) {
    if (isEnvFile(file)) findings.add(`env file ${file} is not ignored by git`);
    if (!existsSync(file) || !statSync(file).isFile() || statSync(file).size > 1_000_000) continue;
    readFileSync(file, "utf8").split("\n").forEach((line, i) => scanLine(line, `${file}:${i + 1}`));
  }
  // The staged copy can differ from the file on disk (staged, then edited), so check it as well.
  for (const line of git("diff", "--cached", "--text", "-U0", "--no-color").split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) scanLine(line, "a staged change");
  }
}

// Added lines of every commit, then every commit message. A secret that was committed and later deleted
// is still public once pushed. --text: for a file git thinks is binary it would print no lines at all.
function scanHistory() {
  let commit = "";
  let file = "";
  for (const line of git("log", "--all", "-m", "-p", "--text", "-U0", "--no-color", "--format=commit %h").split("\n")) {
    if (line.startsWith("commit ")) commit = line.slice(7);
    else if (line.startsWith("+++ b/")) {
      file = line.slice(6);
      if (isEnvFile(file)) findings.add(`env file ${file} in commit ${commit}`);
    } else if (line.startsWith("+")) scanLine(line, `${file} in commit ${commit}`);
  }
  for (const line of git("log", "--all", "--format=commit %h%n%B").split("\n")) {
    if (/^commit [0-9a-f]{7,}$/.test(line)) commit = line.slice(7);
    else scanLine(line, `the message of commit ${commit}`);
  }
}

const mode = process.argv[2];
if (mode === "--hook") {
  let command = "";
  try {
    command = JSON.parse(readFileSync(0, "utf8")).tool_input?.command ?? "";
  } catch {} // no readable tool call: nothing to check
  if (/\bgit\b.*\bcommit\b/s.test(command)) scanWorkingTree();
  if (/\bgit\b.*\bpush\b/s.test(command)) scanHistory();
} else if (mode === "--history") {
  scanHistory();
} else {
  scanWorkingTree();
}

if (findings.size === 0) {
  if (mode !== "--hook") console.log("check-secrets: clean");
  process.exit(0);
}
console.error(
  [
    `check-secrets: blocked, ${findings.size} possible secret(s):`,
    ...[...findings].map((f) => `  - ${f}`),
    "Keep the value in .env.local and remove it here. If it was ever committed, rotate the key too.",
    "A false positive can be marked with 'secret-scan: allow' on the same line.",
  ].join("\n"),
);
process.exit(mode === "--hook" ? 2 : 1);
