import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { EventLog } from "../factory/events.ts";
import { commandGate, trimOutput } from "../factory/gates.ts";
import { type ChangedFile, checkDiff, listChanges } from "../factory/guard.ts";
import { withSpan } from "../src/telemetry.ts";
import { filesChanged } from "./extensions/files-changed.ts";
import { formatTokens, type TokenUsage } from "./usage.ts";

const run = promisify(execFile);

/**
 * Checks the runtime itself runs after a stage (decisions OF6 to OF8). A stage lists them under
 * the `x-checks` extension. The model cannot skip them: they are code, not instructions.
 */
export const CHECK_NAMES = [
  "files-changed",
  "acceptance-test-only",
  "acceptance-test-is-real",
  "acceptance-test-fails",
  "protected-paths",
  "locked-test-unchanged",
  "verify",
  "token-budget",
] as const;
export type CheckName = (typeof CHECK_NAMES)[number];

export interface CommandResult {
  ok: boolean;
  exitCode: number;
  output: string;
}

export interface CheckContext {
  /** The worktree. */
  cwd: string;
  issueNumber: number;
  /** The commit that locked the acceptance test, once it exists. */
  lockCommit?: string;
  /** The stage's name, for messages. */
  stage?: string;
  /** What the stage's agent calls have used so far (all attempts); null when the program did not say. */
  tokenUsage?: TokenUsage | null;
  /** The stage's input-token budget (`x-token-budget`), when it has one. */
  tokenBudget?: number;
  /** Runs a fixed command line in the worktree with a scrubbed environment. Tests replace it. */
  runCommand: (command: string) => Promise<CommandResult>;
}

export interface CheckResult {
  name: CheckName;
  ok: boolean;
  durationMs: number;
  output: string;
}

export function acceptancePath(issueNumber: number): string {
  return `test/acceptance/issue-${issueNumber}.test.ts`;
}

/** A command runner for real runs: no secrets in its environment, output trimmed. */
export function commandRunner(cwd: string, env: NodeJS.ProcessEnv) {
  return (command: string) => commandGate("check", command, { cwd, env }).run();
}

/**
 * The TypeScript compile errors that belong to one file, or null when it compiles. The whole project
 * is checked (a file cannot be checked alone: the settings live in tsconfig.json), but only lines
 * about `path` count, so another file's problem is never blamed on it.
 */
export async function compileErrors(
  path: string,
  runCommand: (command: string) => Promise<CommandResult>,
): Promise<string | null> {
  const result = await runCommand("npx tsc --noEmit --pretty false");
  if (result.ok) return null;
  const lines: string[] = [];
  let inside = false;
  for (const line of result.output.split("\n")) {
    if (line.startsWith(path)) inside = true;
    else if (!/^\s/.test(line)) inside = false;
    if (inside) lines.push(line);
  }
  return lines.length > 0 ? lines.join("\n") : null;
}

const pass = (output = ""): Omit<CommandResult, "exitCode"> => ({ ok: true, output });
const fail = (output: string): Omit<CommandResult, "exitCode"> => ({ ok: false, output });

/** Signs of a test that cannot fail: skipped, focused or unfinished tests. */
const WEAK_TEST = /\b(?:it|test|describe)\s*\.\s*(?:skip|todo|only)\b|\bx(?:it|test|describe)\s*\(/;

/** Signs that a test broke before it could check anything: an import, the app starting, a hook. */
const SETUP_FAILURE =
  /Failed to resolve import|Cannot find module|app exited|SyntaxError|Hook timed out|beforeAll|beforeEach/;

const CHECKS: Record<CheckName, (ctx: CheckContext) => Promise<Omit<CommandResult, "exitCode">>> = {
  // The stage saved at least one file (code in extensions/files-changed.ts).
  "files-changed": filesChanged,

  // The test writer may create exactly one file: the acceptance test.
  async "acceptance-test-only"(ctx) {
    const expected = acceptancePath(ctx.issueNumber);
    const changes = await listChanges(ctx.cwd);
    const others = changes.filter((c) => !(c.path === expected && c.status === "A"));
    if (others.length > 0) {
      return fail(
        `Only ${expected} may be created in this stage. Also changed: ${others.map((c) => c.path).join(", ")}`,
      );
    }
    if (changes.length === 0) return fail(`${expected} was not written.`);
    return pass();
  },

  // OF6: real checks, nothing skipped.
  async "acceptance-test-is-real"(ctx) {
    const file = join(ctx.cwd, acceptancePath(ctx.issueNumber));
    if (!existsSync(file)) return fail(`${acceptancePath(ctx.issueNumber)} does not exist.`);
    const code = readFileSync(file, "utf8");
    if (!/\b(?:it|test)\s*\(/.test(code))
      return fail("The test has no it(...) or test(...) block.");
    if (!/\bexpect\s*\(/.test(code)) return fail("The test makes no expect(...) checks.");
    if (WEAK_TEST.test(code)) return fail("Skipped, focused or unfinished tests are not allowed.");
    return pass();
  },

  // OF8: a test that passes before the feature exists proves nothing.
  async "acceptance-test-fails"(ctx) {
    const path = acceptancePath(ctx.issueNumber);
    const result = await ctx.runCommand(`npx vitest run ${path}`);
    if (result.ok) {
      return fail(
        "The acceptance test already passes, before the feature exists. It proves nothing: write a test that checks the new behaviour.",
      );
    }
    if (/No test files found/i.test(result.output)) return fail(result.output);
    // A test whose setup is broken fails too, but proves nothing about the feature.
    if (!/AssertionError/.test(result.output) && SETUP_FAILURE.test(result.output)) {
      return fail(
        `The acceptance test fails, but not on a failed expect(...), so its setup is probably broken (the app did not start, an import is wrong). It must fail only because the feature is missing. Output:\n${result.output}`,
      );
    }
    return pass(result.output);
  },

  // The stage stayed inside its input-token budget. Unknown usage cannot be judged, so it passes
  // and says so.
  async "token-budget"(ctx) {
    if (ctx.tokenBudget === undefined) return pass("No token budget is set for this stage.");
    if (!ctx.tokenUsage) {
      return pass("Token usage is unknown for this agent program, so the budget was not checked.");
    }
    const used = ctx.tokenUsage.input;
    if (used > ctx.tokenBudget) {
      return fail(
        `${ctx.stage ?? "The stage"} used ${formatTokens(used)} input tokens, budget ${formatTokens(ctx.tokenBudget)}.`,
      );
    }
    return pass(`Used ${formatTokens(used)} of ${formatTokens(ctx.tokenBudget)} input tokens.`);
  },

  // Only src/** and new files under test/ may change (milestone 1's guard, unchanged).
  async "protected-paths"(ctx) {
    const problems = checkDiff(await listChanges(ctx.cwd));
    return problems.length === 0 ? pass() : fail(problems.join("\n"));
  },

  // OF7: the locked test is exactly as it was committed.
  async "locked-test-unchanged"(ctx) {
    const path = acceptancePath(ctx.issueNumber);
    if (!ctx.lockCommit) return fail("No acceptance test was locked before this stage.");
    if (!existsSync(join(ctx.cwd, path))) return fail(`${path} was deleted.`);
    try {
      await run("git", ["diff", "--quiet", ctx.lockCommit, "--", path], { cwd: ctx.cwd });
      return pass();
    } catch {
      return fail(`${path} was changed after it was locked.`);
    }
  },

  // typecheck + lint + test + build, exactly what a person runs before finishing.
  async verify(ctx) {
    const result = await ctx.runCommand("npm run verify");
    return result.ok ? pass() : fail(result.output);
  },
};

/**
 * The last look before a branch can become a pull request: everything the whole run committed,
 * from `base` to HEAD, stays inside the rules. The per-stage checks only see one stage's edits, and
 * stages without checks (triage, handoff) could otherwise commit changes, for example to a
 * workflow file, that the pushed branch would carry into CI. Returns the problems, if any.
 */
export async function branchProblems(
  cwd: string,
  base: string,
  issueNumber: number,
  lockCommit: string | undefined,
): Promise<string[]> {
  const { stdout } = await run(
    "git",
    ["diff", "--name-status", "--no-renames", "-z", `${base}..HEAD`],
    {
      cwd,
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  const parts = stdout.split("\0").filter(Boolean);
  const changes: ChangedFile[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const code = parts[i] as string;
    const status = code.startsWith("A") ? "A" : code.startsWith("D") ? "D" : "M";
    changes.push({ status, path: parts[i + 1] as string });
  }
  // The acceptance test is the one file allowed under test/acceptance/: it must be as it was locked.
  const acceptance = acceptancePath(issueNumber);
  const problems = checkDiff(changes.filter((change) => change.path !== acceptance));
  if (changes.some((change) => change.path === acceptance)) {
    try {
      if (!lockCommit) throw new Error("not locked");
      await run("git", ["diff", "--quiet", lockCommit, "HEAD", "--", acceptance], { cwd });
    } catch {
      problems.push(`${acceptance}: not the locked acceptance test`);
    }
  }
  return problems;
}

/** Runs checks in order and stops at the first failure. Each check is one span and one event. */
export async function runChecks(
  names: CheckName[],
  ctx: CheckContext,
  log: EventLog,
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const name of names) {
    const started = Date.now();
    const outcome = await withSpan("factory.check", { "check.name": name }, async (span) => {
      const result = await CHECKS[name](ctx);
      span.setAttribute("check.ok", result.ok);
      return result;
    });
    const entry = {
      name,
      ...outcome,
      output: trimOutput(outcome.output),
      durationMs: Date.now() - started,
    };
    results.push(entry);
    log.emit(entry.ok ? "check.passed" : "check.failed", {
      check: name,
      durationMs: entry.durationMs,
      ...(entry.ok ? {} : { error: entry.output }),
    });
    if (!entry.ok) break;
  }
  return results;
}
