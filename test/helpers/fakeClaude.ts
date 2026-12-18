import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A pretend `claude` program for tests (like fakeOllama.ts, but a command on the PATH). It keeps its
 * state next to itself, so it works even when the factory hides the test's environment variables.
 *
 * - `claude auth status` answers like a signed-in Claude Code (or not, when `signedIn` is false).
 * - `claude -p ...` records its arguments, the prompt on standard input and whether ANTHROPIC_API_KEY
 *   or ANTHROPIC_AUTH_TOKEN reached it, then prints the next queued JSON result. Like the real one, its price is a running total: 0.5 per call so far. A queued entry may
 *   also write files in the current folder, as the real one would with its Write tool.
 */
export interface FakeClaudeReply {
  /** The JSON fields to print; type "result" and a session id are added when missing. */
  json?: Record<string, unknown>;
  /** Files to write (relative to the folder `claude` runs in) before answering. */
  write?: Record<string, string>;
}

const SCRIPT = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const dir = __dirname;
const args = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8"));
if (args[0] === "auth") {
  process.stdout.write(JSON.stringify({ loggedIn: state.signedIn }));
  process.exit(state.signedIn ? 0 : 1);
}
let prompt = "";
process.stdin.on("data", (chunk) => { prompt += chunk; });
process.stdin.on("end", () => {
  const callsFile = path.join(dir, "calls.jsonl");
  const calls = fs.existsSync(callsFile) ? fs.readFileSync(callsFile, "utf8").trim().split("\\n").filter(Boolean) : [];
  const env = { ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN: process.env.ANTHROPIC_AUTH_TOKEN };
  fs.appendFileSync(callsFile, JSON.stringify({ args, prompt, env, cwd: process.cwd() }) + "\\n");
  const reply = state.replies[Math.min(calls.length, state.replies.length - 1)] || {};
  for (const [file, text] of Object.entries(reply.write || {})) {
    fs.mkdirSync(path.dirname(path.join(process.cwd(), file)), { recursive: true });
    fs.writeFileSync(path.join(process.cwd(), file), text);
  }
  process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "ok", session_id: "session-" + (calls.length + 1), num_turns: 2, total_cost_usd: 0.5 * (calls.length + 1), usage: { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 20 }, ...reply.json }));
});
`;

export interface FakeClaudeCall {
  args: string[];
  prompt: string;
  env: { ANTHROPIC_API_KEY?: string; ANTHROPIC_AUTH_TOKEN?: string };
  cwd: string;
}

/** Writes the pretend `claude` into a new folder. Put `dir` first on the PATH. */
export function makeFakeClaude(replies: FakeClaudeReply[] = [{}], signedIn = true) {
  const dir = mkdtempSync(join(tmpdir(), "fake-claude-"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "state.json"), JSON.stringify({ replies, signedIn }));
  const file = join(dir, "claude");
  writeFileSync(file, SCRIPT);
  chmodSync(file, 0o755);
  return {
    dir,
    calls(): FakeClaudeCall[] {
      try {
        return readFileSync(join(dir, "calls.jsonl"), "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
      } catch {
        return [];
      }
    },
  };
}
