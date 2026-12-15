import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { RunResult } from "./run.ts";
import { formatTokens } from "./usage.ts";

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

const RATE_LIMITED_HEADLINE = "The factory stopped because the model's usage limit was reached.";
const UNAVAILABLE_HEADLINE = "The factory stopped because the model service was unavailable.";

/** The three status labels. Exactly one is on an issue after a run. */
export const STATUS_LABELS = ["factory: done", "factory: needs info", "factory: failed"] as const;
export type StatusLabel = (typeof STATUS_LABELS)[number];

/**
 * The label for a run's result. "needs info" means the ticket or the model's work is the problem,
 * so a person has to act (edit the ticket, or comment /factory to try again). "failed" means the
 * factory itself stopped with an error, so a new version of the factory (a push to main) may fix it.
 */
export function statusLabel(status: RunResult["status"]): StatusLabel {
  switch (status) {
    case "finished":
      return "factory: done";
    case "not-built":
    case "checks-failed":
    case "ticket-rejected":
      return "factory: needs info";
    case "refused":
    case "stage-failed":
      return "factory: failed";
  }
}

/** "3 min 12 s", or "42 s". */
function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

/**
 * A table of what each stage cost: minutes and tokens. Tokens are "unknown" when the agent program
 * does not report them. Empty when no stage ran.
 */
export function usageTable(result: RunResult): string {
  if (result.stages.length === 0) return "";
  const rows = result.stages.map(
    (r) =>
      `| ${r.stage} | ${r.model || "default"} | ${formatDuration(r.durationMs ?? 0)} | ${formatTokens(r.usage?.input)} | ${formatTokens(r.usage?.output)} |`,
  );
  return [
    "| Stage | Model | Time | Input tokens | Output tokens |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
}

/** The handoff stage's report for the author, when that stage ran. */
function handoffReport(result: RunResult): string {
  return result.stages.find((record) => record.stage === "handoff")?.output.trim() ?? "";
}

/** The comment for the issue: a one-line result, then the handoff report or the plain reason. */
export function issueComment(result: RunResult): string {
  const detail = handoffReport(result) || result.message;
  const table = usageTable(result);
  return `**Factory run for #${result.issue}:** ${result.rateLimited ? RATE_LIMITED_HEADLINE : result.modelUnavailable ? UNAVAILABLE_HEADLINE : HEADLINES[result.status]}\n\n${detail}\n${table ? `\n${table}\n` : ""}${agentLogBlock(result)}`;
}

/** The end of the failed stage's agent output, collapsed. The full file is in the run's artifact. */
function agentLogBlock(result: RunResult): string {
  const log = result.agentLog;
  if (!log) return "";
  // A fence longer than any run of backticks in the text cannot be closed early by it.
  const fence = "`".repeat(
    Math.max(3, ...[...log.tail.matchAll(/`+/g)].map((m) => m[0].length + 1)),
  );
  return `\n<details>\n<summary>Last lines of the agent output for stage "${log.stage}" (full output: ${log.file} in the run artifact)</summary>\n\n${fence}text\n${log.tail}\n${fence}\n\n</details>\n`;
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

/** The result for a run that died on an unexpected error, so it can still be reported. */
export function crashResult(issue: number, repoRoot: string, error: string): RunResult {
  return {
    status: "stage-failed",
    message: `The factory crashed with an unexpected error: ${error.slice(0, 800)}`,
    issue,
    stages: [],
    eventsFile: join(repoRoot, ".factory", "runs", `issue-${issue}`, "events.jsonl"),
  };
}

/** Writes `comment.md`, `result.json` (the status label, read by the workflow), and `pull-request.md` only when there is something to open a pull request for. */
export function writeReports(result: RunResult): void {
  const dir = dirname(result.eventsFile);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "comment.md"), issueComment(result));
  const { issue, status } = result;
  writeFileSync(
    join(dir, "result.json"),
    `${JSON.stringify({ issue, status, label: statusLabel(status), rateLimited: result.rateLimited || undefined, modelUnavailable: result.modelUnavailable || undefined }, null, 2)}\n`,
  );
  if (result.status === "finished") {
    writeFileSync(join(dir, "pull-request.md"), pullRequestBody(result));
  }
}
