import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface FakeClaudeCall {
  args: string[];
  stdin: string;
  /** Names (not values) of the environment variables the process had. */
  envNames: string[];
  cwd: string;
}

export interface FakeClaude {
  /** Put this at the front of PATH. */
  dir: string;
  calls: () => Promise<FakeClaudeCall[]>;
}

const SCRIPT = `
const { appendFileSync, readFileSync } = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("2.0.0 (Claude Code)"); process.exit(0); }
const stdin = readFileSync(0, "utf8");
appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({
  args, stdin, envNames: Object.keys(process.env), cwd: process.cwd(),
}) + "\\n");
const mode = process.env.FAKE_CLAUDE_MODE || "ok";
if (mode === "not-logged-in") {
  console.log(JSON.stringify({ type: "result", is_error: true, result: "Not logged in · Please run /login" }));
  process.exit(1);
}
if (mode === "api-error") {
  console.log(JSON.stringify({ type: "result", is_error: true, result: "Overloaded upstream service" }));
  process.exit(1);
}
if (mode === "malformed-json") {
  process.stdout.write("not json at all");
  process.exit(0);
}
if (mode === "nonzero-stderr") {
  // Write more than the operating-system pipe buffer to verify stderr is drained without deadlocking.
  process.stderr.write("x".repeat(16384) + "\\nfatal: bad configuration tail");
  process.exit(2);
}
if (mode === "timeout") {
  setTimeout(() => {}, 60_000);
  return;
}
if (mode === "utf8-split") {
  const payload = Buffer.from(JSON.stringify({
    type: "result", is_error: false, result: "Moonbeam 🌙 — café [1]",
    usage: { input_tokens: 7, output_tokens: 3 },
  }), "utf8");
  const emojiAt = payload.indexOf(Buffer.from("🌙", "utf8"));
  process.stdout.write(payload.subarray(0, emojiAt + 2));
  setTimeout(() => {
    process.stdout.write(payload.subarray(emojiAt + 2));
    process.exit(0);
  }, 20);
  return;
}
console.log(JSON.stringify({
  type: "result", is_error: false, result: "FAKE CLAUDE CODE ANSWER [1]",
  usage: { input_tokens: 7, output_tokens: 3 },
}));
`;

/** A stand-in for the `claude` command (Claude Code): records how it was called and answers with one JSON result. */
export async function makeFakeClaude(root: string, logFile: string): Promise<FakeClaude> {
  const dir = join(root, "bin");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "claude.js"), SCRIPT);
  const unix = join(dir, "claude");
  await writeFile(unix, `#!/bin/sh\nexec node "$(dirname "$0")/claude.js" "$@"\n`);
  await chmod(unix, 0o755);
  await writeFile(join(dir, "claude.cmd"), `@node "%~dp0claude.js" %*\r\n`);
  await writeFile(logFile, "");
  return {
    dir,
    calls: async () =>
      (await readFile(logFile, "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as FakeClaudeCall),
  };
}
