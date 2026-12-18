import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { withSpan } from "../src/telemetry.ts";
import type { EventLog } from "./events.ts";
import { acceptanceMatchesSpec } from "./extensions/acceptance-matches-spec.ts";
import {
  acceptancePath,
  acceptanceTestFails,
  acceptanceTestIsReal,
  acceptanceTestOnly,
  lockedTestUnchanged,
} from "./extensions/acceptance-test.ts";
import type { CodeFacts } from "./extensions/code-facts.ts";
import { filesChanged } from "./extensions/files-changed.ts";
import { protectedPaths } from "./extensions/protected-paths.ts";
import { specAim } from "./extensions/spec-aim.ts";
import { tokenBudget } from "./extensions/token-budget.ts";
import { commandGate, trimOutput } from "./gates.ts";
import { type ChangedFile, checkDiff } from "./guard.ts";
import type { TokenUsage } from "./usage.ts";

const run = promisify(execFile);

/**
 * Checks the runtime itself runs after a stage (decisions OF6 to OF8). A stage lists them under
 * the `x-checks` extension. The model cannot skip them: they are code, not instructions.
 */
export const CHECK_NAMES = [
  "files-changed",
  "acceptance-test-only",
  "acceptance-test-is-real",
  "acceptance-test-matches-spec",
  "spec-aim",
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
  /** The ticket text and the spec the first stage wrote: what "acceptance-test-matches-spec" compares the test with. */
  ticketText?: string;
  spec?: string;
  /** The stage's raw answer (spec stage only), so "spec-aim" can catch an empty spec after "ready". */
  stageOutput?: string;
  /** The facts the code found (spec stage only), for "spec-aim". */
  facts?: CodeFacts;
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
  /** "compile" is the agent loop's own final check, listed when the agent gave up on it. */
  name: CheckName | "compile";
  ok: boolean;
  durationMs: number;
  output: string;
}

/** A command runner for real runs: no secrets in its environment, output trimmed. */
export function commandRunner(cwd: string, env: NodeJS.ProcessEnv) {
  return (command: string) => commandGate("check", command, { cwd, env }).run();
}

const pass = (output = ""): Omit<CommandResult, "exitCode"> => ({ ok: true, output });
const fail = (output: string): Omit<CommandResult, "exitCode"> => ({ ok: false, output });

const CHECKS: Record<CheckName, (ctx: CheckContext) => Promise<Omit<CommandResult, "exitCode">>> = {
  // Everything except `verify` is our own addition, one file each in extensions/.
  "files-changed": filesChanged,
  "acceptance-test-only": acceptanceTestOnly,
  "acceptance-test-is-real": acceptanceTestIsReal,
  "acceptance-test-matches-spec": acceptanceMatchesSpec,
  "spec-aim": specAim,
  "acceptance-test-fails": acceptanceTestFails,
  "protected-paths": protectedPaths,
  "locked-test-unchanged": lockedTestUnchanged,
  "token-budget": tokenBudget,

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
  if (lockCommit || changes.some((change) => change.path === acceptance)) {
    try {
      if (!lockCommit || !existsSync(join(cwd, acceptance))) throw new Error("not locked");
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
