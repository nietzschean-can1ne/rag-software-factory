import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { factsForReport } from "./extensions/code-facts.ts";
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

/** The three status labels. Exactly one is on an issue after a run. */
export const STATUS_LABELS = ["factory: done", "factory: needs info", "factory: failed"] as const;
export type StatusLabel = (typeof STATUS_LABELS)[number];

/**
 * The label for a run's result. Only triage saying "needs more detail" (not-built) gives "needs info":
 * a person edits the ticket. "failed" covers a run whose checks failed and a run that hit an error;
 * the comment says which, and a person can comment /factory to try again.
 */
export function statusLabel(status: RunResult["status"]): StatusLabel {
  switch (status) {
    case "finished":
      return "factory: done";
    case "not-built":
      return "factory: needs info";
    case "checks-failed":
    case "ticket-rejected":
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
  // Claude Code reports turns and an API price; the Ollama loop does not.
  if (result.stages.some((r) => r.harness.startsWith("claude-code")))
    return claudeUsageTable(result);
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

/**
 * The Claude Code table: the mode and model, then turns, tokens (from Claude Code's JSON) and the
 * price those tokens would have at API prices. A subscription is not billed per token, so that
 * figure is only for comparison.
 */
function claudeUsageTable(result: RunResult): string {
  const rows = result.stages.map(
    (r) =>
      `| ${r.stage} | ${r.model || "default"} | ${formatDuration(r.durationMs ?? 0)} | ${r.turns ?? "unknown"} | ${formatTokens(r.usage?.input)} | ${formatTokens(r.usage?.output)} | ${r.apiPriceUsd === undefined ? "unknown" : `$${r.apiPriceUsd.toFixed(2)}`} |`,
  );
  const total = result.stages.reduce((sum, r) => sum + (r.apiPriceUsd ?? 0), 0);
  return [
    "**Mode:** Claude Code, signed in with a Claude subscription (not an API key).",
    [
      "| Stage | Model | Time | Turns | Input tokens | Output tokens | API price |",
      "| --- | --- | --- | --- | --- | --- | --- |",
      ...rows,
    ].join("\n"),
    `API price total: $${total.toFixed(2)}. This is what these tokens would cost on the API; not billed on a subscription.`,
  ].join("\n\n");
}

/** The model's own handoff text, when that stage ran. It only sees earlier model answers, never check results. */
function handoffReport(result: RunResult): string {
  return result.stages.find((record) => record.stage === "handoff")?.output.trim() ?? "";
}

/** A backtick fence longer than any run of backticks in `text`, so the text cannot close it early. */
function fenceFor(text: string): string {
  return "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
}

/** Shifts Markdown headings inside `text` down so none sits above `minLevel`, ignoring fenced code blocks. */
function demoteHeadings(text: string, minLevel = 4): string {
  const lines = text.split("\n");
  let fenceChar: string | null = null;
  let fenceLen = 0;
  let lowest = 7;
  const headingLines: boolean[] = [];
  for (const line of lines) {
    const fence = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      const run = fence[1] as string;
      if (!fenceChar) {
        fenceChar = run[0] as string;
        fenceLen = run.length;
      } else if (run[0] === fenceChar && run.length >= fenceLen) {
        fenceChar = null;
        fenceLen = 0;
      }
      headingLines.push(false);
      continue;
    }
    if (!fenceChar) {
      const heading = /^(#{1,6})\s/.exec(line);
      if (heading) {
        lowest = Math.min(lowest, (heading[1] as string).length);
        headingLines.push(true);
        continue;
      }
    }
    headingLines.push(false);
  }
  const shift = lowest < minLevel ? minLevel - lowest : 0;
  if (shift === 0) return text;
  return lines
    .map((line, index) => {
      if (!headingLines[index]) return line;
      return line.replace(
        /^(#{1,6})(\s)/,
        (_match, hashes: string, space: string) =>
          `${"#".repeat(Math.min(6, hashes.length + shift))}${space}`,
      );
    })
    .join("\n");
}

/** The last lines of a failed check's output: enough to see the error, short enough to read. */
function lastLines(text: string, count = 15): string {
  return text.trim().split("\n").slice(-count).join("\n");
}

/** Every check that ran: passed, noted (soft check on a passing stage), or failed with the last lines of its error. */
function checksSection(result: RunResult): string {
  const lines: string[] = [];
  for (const record of result.stages) {
    for (const check of record.checks) {
      if (check.ok) {
        lines.push(`- ${record.stage}: ${check.name} passed`);
      } else if (record.outcome === "passed") {
        lines.push(`- ${record.stage}: ${check.name} noted (run continued)`);
      } else {
        lines.push(`- ${record.stage}: ${check.name} **failed**`);
        const tail = lastLines(check.output);
        const fence = fenceFor(tail);
        lines.push("", `  ${fence}text`, tail.replace(/^/gm, "  "), `  ${fence}`, "");
      }
    }
  }
  return lines.length > 0 ? `**Checks**\n\n${lines.join("\n")}` : "";
}

/** The stages that ran, in order, as a path: "triage → write-tests → implement". Empty when none ran. */
function pathLine(result: RunResult): string {
  return result.stages.length > 0
    ? `**Path:** ${result.stages.map((record) => record.stage).join(" → ")}`
    : "";
}

/** The files each stage wrote and the factory then threw away, because that stage failed (a check failed, or it gave up after its repairs). */
function thrownAwaySection(result: RunResult): string {
  return result.stages
    .filter((record) => record.thrownAway.length > 0)
    .map((record) => `**Thrown away (${record.stage} failed):** ${record.thrownAway.join(", ")}`)
    .join("\n\n");
}

/** Facts only: what the code knows from the run itself. No model text. */
function facts(result: RunResult): string {
  const changed = result.changedFiles ?? [];
  return [
    usageTable(result),
    checksSection(result),
    changed.length > 0 ? `**Changed files**\n\n${changed.map((f) => `- ${f}`).join("\n")}` : "",
    thrownAwaySection(result),
    // Only a finished run opens a pull request; the workflow adds the link below once it exists.
    result.status === "finished" ? "" : "No pull request was opened.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** The model's handoff text, labelled so nobody mistakes it for a result. Empty when there is none. */
function modelSummary(result: RunResult): string {
  const text = handoffReport(result);
  return text ? `### Summary written by the model (not checked)\n\n${demoteHeadings(text)}` : "";
}

/** What the factory found in the code (built by code), shown with the other facts. */
function codeFactsSection(result: RunResult): string {
  const found = result.stages.find((record) => record.codeFacts)?.codeFacts;
  return found ? factsForReport(found, result.changedFiles ?? []) : "";
}

/** The spec the model wrote, labelled so nobody mistakes it for a result. Empty when there is none. */
function specSection(result: RunResult): string {
  const record = result.stages.find((entry) => entry.spec);
  if (!record?.spec) return "";
  // The code-built facts already list what tests pin, so the model's own copy is left out here.
  const spec = demoteHeadings(
    record.spec
      .replace(/^#{2,4}\s*Do not change[^\n]*\n[\s\S]*?(?=^#{2,4}\s|(?![\s\S]))/im, "")
      .trim(),
  );
  const notes = (record.specNotes ?? []).map(
    (note) =>
      `> Note: the factory's code still found problems in this spec after one repair try, and went on with it as it is.\n${note
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n")}`,
  );
  return [`### Spec written by the model (not checked)\n\n${spec}`, ...notes].join("\n\n");
}

/** The comment for the issue: the run and its result (said once), then the facts, then the model's summary under its own heading. */
export function issueComment(result: RunResult): string {
  return `${[
    `**Factory run for #${result.issue}**`,
    `**Result:** ${result.message}`,
    pathLine(result),
    facts(result),
    codeFactsSection(result),
    specSection(result),
    modelSummary(result),
  ]
    .filter(Boolean)
    .join("\n\n")}\n${agentLogBlock(result)}`;
}

/** The end of the failed stage's agent output, collapsed. The full file is in the run's artifact. */
function agentLogBlock(result: RunResult): string {
  const log = result.agentLog;
  if (!log) return "";
  const fence = fenceFor(log.tail);
  return `\n<details>\n<summary>Last lines of the agent output for stage "${log.stage}" (full output: ${log.file} in the run artifact)</summary>\n\n${fence}text\n${log.tail}\n${fence}\n\n</details>\n`;
}

/** The draft pull request description. It starts with "Closes #N" so merging closes the issue. */
export function pullRequestBody(result: RunResult): string {
  return [
    `Closes #${result.issue}`,
    "",
    "Built by the Moonbeam software factory. This is a draft: a person reviews it before it merges.",
    "",
    facts(result),
    "",
    modelSummary(result),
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
    `${JSON.stringify({ issue, status, label: statusLabel(status) }, null, 2)}\n`,
  );
  if (result.status === "finished") {
    writeFileSync(join(dir, "pull-request.md"), pullRequestBody(result));
  }
}
