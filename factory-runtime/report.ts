import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { RunResult } from "./run.ts";

/**
 * What the GitHub Actions workflow posts. The runtime writes plain Markdown files and the workflow
 * only hands them to `gh`, so model text never passes through a shell command line.
 */

/** True inside a GitHub Actions job, which is a fresh virtual machine thrown away after the run. */
export function inGitHubActions(env: NodeJS.ProcessEnv): boolean {
  return env.GITHUB_ACTIONS === "true";
}

/** On a personal computer the agents run unsandboxed, so the person must say they understand. */
export function sandboxAllowed(argv: string[], env: NodeJS.ProcessEnv): boolean {
  return inGitHubActions(env) || argv.includes("--unsandboxed");
}

const HEADLINES: Record<RunResult["status"], string> = {
  finished: "The factory built this and every check passed.",
  "not-built": "The factory did not build this yet: the issue needs more detail.",
  "checks-failed": "The factory tried, but its checks failed, so no pull request was opened.",
  "ticket-rejected": "The factory could not accept this issue.",
  refused: "The factory could not start.",
  "stage-failed": "The factory stopped because a stage failed.",
};

/** The handoff stage's report for the author, when that stage ran. */
function handoffReport(result: RunResult): string {
  return result.stages.find((record) => record.stage === "handoff")?.output.trim() ?? "";
}

/** The comment for the issue: a one-line result, then the handoff report or the plain reason. */
export function issueComment(result: RunResult): string {
  const detail = handoffReport(result) || result.message;
  return `**Factory run for #${result.issue}:** ${HEADLINES[result.status]}\n\n${detail}\n`;
}

/** The draft pull request description. It starts with "Closes #N" so merging closes the issue. */
export function pullRequestBody(result: RunResult): string {
  const report = handoffReport(result) || result.message;
  return [
    `Closes #${result.issue}`,
    "",
    "Built by the Moonbeam software factory. This is a draft: a person reviews it before it merges.",
    "",
    report,
    "",
  ].join("\n");
}

/** Writes `comment.md`, and `pull-request.md` only when there is something to open a pull request for. */
export function writeReports(result: RunResult): void {
  const dir = dirname(result.eventsFile);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "comment.md"), issueComment(result));
  if (result.status === "finished") {
    writeFileSync(join(dir, "pull-request.md"), pullRequestBody(result));
  }
}
