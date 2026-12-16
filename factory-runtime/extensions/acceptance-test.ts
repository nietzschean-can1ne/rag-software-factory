import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { listChanges } from "../../factory/guard.ts";
import type { CheckContext } from "../checks.ts";

/**
 * Our own addition to the Open Factory Spec, not part of it: the checks around the acceptance test,
 * the one test the `write-tests` stage writes before any code exists (decisions OF6 to OF8):
 *   acceptance-test-only      the stage created that one file and nothing else
 *   acceptance-test-is-real   it has checks and none of them is skipped
 *   acceptance-test-fails     it fails today, for the right reason (the feature is missing)
 *   locked-test-unchanged     later stages left it exactly as it was committed
 */

type Result = { ok: boolean; output: string };
const run = promisify(execFile);
const pass = (output = ""): Result => ({ ok: true, output });
const fail = (output: string): Result => ({ ok: false, output });

export function acceptancePath(issueNumber: number): string {
  return `test/acceptance/issue-${issueNumber}.test.ts`;
}

/** Signs of a test that cannot fail: skipped, focused or unfinished tests. */
const WEAK_TEST = /\b(?:it|test|describe)\s*\.\s*(?:skip|todo|only)\b|\bx(?:it|test|describe)\s*\(/;

/** Signs that a test broke before it could check anything: an import, the app starting, a hook. */
const SETUP_FAILURE =
  /Failed to resolve import|Cannot find module|app exited|SyntaxError|Hook timed out|beforeAll|beforeEach/;

/** The test writer may create exactly one file: the acceptance test. */
export async function acceptanceTestOnly(ctx: CheckContext): Promise<Result> {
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
}

/** OF6: real checks, nothing skipped. */
export async function acceptanceTestIsReal(ctx: CheckContext): Promise<Result> {
  const file = join(ctx.cwd, acceptancePath(ctx.issueNumber));
  if (!existsSync(file)) return fail(`${acceptancePath(ctx.issueNumber)} does not exist.`);
  const code = readFileSync(file, "utf8");
  if (!/\b(?:it|test)\s*\(/.test(code)) return fail("The test has no it(...) or test(...) block.");
  if (!/\bexpect\s*\(/.test(code)) return fail("The test makes no expect(...) checks.");
  if (WEAK_TEST.test(code)) return fail("Skipped, focused or unfinished tests are not allowed.");
  return pass();
}

/** OF8: a test that passes before the feature exists proves nothing. */
export async function acceptanceTestFails(ctx: CheckContext): Promise<Result> {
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
}

/** OF7: the locked test is exactly as it was committed. */
export async function lockedTestUnchanged(ctx: CheckContext): Promise<Result> {
  const path = acceptancePath(ctx.issueNumber);
  if (!ctx.lockCommit) return fail("No acceptance test was locked before this stage.");
  if (!existsSync(join(ctx.cwd, path))) return fail(`${path} was deleted.`);
  try {
    await run("git", ["diff", "--quiet", ctx.lockCommit, "--", path], { cwd: ctx.cwd });
    return pass();
  } catch {
    return fail(`${path} was changed after it was locked.`);
  }
}
