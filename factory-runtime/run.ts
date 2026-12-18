/**
 * The runtime core: runs the blueprint in factory/ for one GitHub issue.
 *
 * The main path: check the definition, read the ticket, make a worktree, then run the stages the
 * blueprint's `to` edges lead through: triage, then (when the ticket is ready) write-tests,
 * implement and handoff. One stage is run by stage.ts; git work is in worktree.ts. On a personal
 * computer it needs --unsandboxed; in GitHub Actions (.github/workflows/factory.yml) the job's
 * virtual machine is the sandbox.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { initTelemetry, withSpan } from "../src/telemetry.ts";
import { checkOllama, ollamaUrl } from "./agent.ts";
import { branchProblems, type CommandResult, commandRunner } from "./checks.ts";
import { checkClaudeCode } from "./claude-code-agent.ts";
import { createEventLog } from "./events.ts";
import { type FactoryAgent, factoryAgent } from "./extensions/factory-agent.ts";
import { chooseFactoryAgent } from "./extensions/first-launch.ts";
import { isReady } from "./extensions/spec-aim.ts";
import { scrubbedEnv } from "./gates.ts";
import { type Harness, type RunHarness, resolveHarness, runHarness } from "./harness.ts";
import { apiKeyFor } from "./providers.ts";
import { crashResult, sandboxAllowed, writeReports } from "./report.ts";
import { loadFactoryTree, type Mapping } from "./spec.ts";
import { type RunContext, runStage, type StageRecord } from "./stage.ts";
import { unsupportedFeatures } from "./support.ts";
import { fetchIssue, parsePlainTicket, type RawIssue } from "./ticket.ts";
import { changedFilesSince, createWorktree } from "./worktree.ts";

export type RunStatus =
  | "finished"
  | "checks-failed"
  | "stage-failed"
  | "ticket-rejected"
  | "refused"
  /** Triage said the ticket needs more detail, so nothing was built. */
  | "not-built";

export interface RunResult {
  status: RunStatus;
  message: string;
  issue: number;
  branch?: string;
  worktree?: string;
  /** The commit the run's branch started from, so the report can list the files it changed. */
  baseCommit?: string;
  /** Files the branch changed compared with where it started. Filled in just before the report is written. */
  changedFiles?: string[];
  stages: StageRecord[];
  eventsFile: string;
  /** The end of the agent program's output for the stage that failed (the full log is in the run folder). */
  agentLog?: { stage: string; file: string; tail: string };
}

export interface RunDeps {
  repoRoot: string;
  /** The Factory tree. Defaults to factory/ in repoRoot. */
  factoryRoot?: string;
  /** Where keys are read from. Defaults to process.env. */
  env?: NodeJS.ProcessEnv;
  fetchIssue?: (number: number) => Promise<RawIssue>;
  runHarness?: RunHarness;
  /** What runs each stage. Defaults to FACTORY_AGENT in `env`, and then to claude. */
  agent?: FactoryAgent;
  /** Builds the command runner for checks. Tests replace it. */
  commandRunner?: (
    cwd: string,
    env: NodeJS.ProcessEnv,
  ) => (command: string) => Promise<CommandResult>;
}

export { isReady };

/** The most stage steps one blueprint run may take before stopping a cycle. */
const MAX_STAGE_STEPS = 20;

/**
 * The stage after this one. A stage with one `to` stage always goes there. A stage with a choice
 * (triage) goes to its first stage when the answer is "ready", and to "end" when it is not: the
 * ticket needs more detail.
 */
export function nextStage(to: unknown, answer: string): string {
  if (typeof to === "string") return to;
  const first = Array.isArray(to) ? (to[0] as { stage: string }).stage : "end";
  return isReady(answer) ? first : "end";
}

export async function runBlueprint(issueNumber: number, deps: RunDeps): Promise<RunResult> {
  const { repoRoot } = deps;
  const env = deps.env ?? process.env;
  const factoryRoot = deps.factoryRoot ?? join(repoRoot, "factory");
  const log = createEventLog(
    join(repoRoot, ".factory", "runs", `issue-${issueNumber}`, "events.jsonl"),
  );
  const stages: StageRecord[] = [];
  const finish = (status: RunStatus, message: string, extra: Partial<RunResult> = {}) => {
    log.emit("run.finished", { status });
    return { status, message, issue: issueNumber, stages, eventsFile: log.file, ...extra };
  };

  return withSpan(
    "factory.run",
    { "session.id": `issue-${issueNumber}`, "factory.issue": issueNumber },
    async () => {
      log.emit("run.started", { issue: issueNumber });

      // 1. The definition: valid against the spec, and only features this runtime honours.
      const { tree, problems } = loadFactoryTree(factoryRoot);
      const refusals = problems.length > 0 ? problems : unsupportedFeatures(tree);
      if (refusals.length > 0) {
        log.emit("definition.refused", { problems: refusals.join("; ") });
        const list = refusals.map((p) => `  - ${p}`).join("\n");
        return finish("refused", `The factory definition cannot run:\n${list}`);
      }
      const blueprint = tree.factory.blueprint as Mapping;
      const stageMap = blueprint.stages as Record<string, Mapping>;
      const workerOf = (stage: Mapping) => (stage.worker ?? blueprint.worker) as string;

      // 2. Every worker's harness and key, and (for Ollama) the model, before any work starts.
      const harnesses = new Map<string, Harness>();
      try {
        const agent = deps.agent ?? factoryAgent(env);
        log.emit("agent.chosen", { agent });
        for (const stage of Object.values(stageMap)) {
          harnesses.set(workerOf(stage), resolveHarness(tree, workerOf(stage), agent, env));
        }
        // Tests that replace runHarness do not need Ollama, Claude Code or provider keys.
        if (!deps.runHarness) {
          for (const harness of new Set([...harnesses.values()])) {
            if (harness.type === "claude-code") await checkClaudeCode(env);
            else if (harness.provider) apiKeyFor(harness.provider, env);
            else if (harness.type === "ollama")
              await checkOllama(ollamaUrl(env.OLLAMA_HOST), harness.model);
          }
        }
      } catch (error) {
        return finish("refused", error instanceof Error ? error.message : String(error));
      }

      // 3. The ticket: plain language, from a trusted author.
      const parsed = parsePlainTicket(await (deps.fetchIssue ?? fetchIssue)(issueNumber));
      if (!parsed.ok) {
        log.emit("ticket.rejected", { problems: parsed.problems.join("; ") });
        const list = parsed.problems.map((p) => `  - ${p}`).join("\n");
        return finish(
          "ticket-rejected",
          `Issue #${issueNumber} is not a complete ticket:\n${list}`,
        );
      }
      log.emit("ticket.accepted", { title: parsed.ticket.title });

      // 4. A worktree on its own branch keeps the person's checkout untouched.
      const made = await createWorktree(repoRoot, issueNumber, env, log);
      if (typeof made === "string") return finish("refused", made);
      const where = { branch: made.branch, worktree: made.path, baseCommit: made.baseCommit };
      const checkEnv = scrubbedEnv(env);
      const runCommand = (deps.commandRunner ?? commandRunner)(made.path, checkEnv);
      // The worktree gets its own packages. Linking the person's node_modules would let an agent
      // write through to their real checkout, where no check or review would see it.
      if (existsSync(join(repoRoot, "node_modules"))) {
        const install = await runCommand("npm ci");
        if (!install.ok) throw new Error(`npm ci failed in the worktree:\n${install.output}`);
      }

      // 5. The stages, one after the other, as far as the blueprint's edges lead.
      const run: RunContext = {
        issueNumber,
        ticket: parsed.ticket,
        tree,
        factoryRoot,
        worktree: made.path,
        log,
        env: checkEnv,
        resolveApiKey: (provider) => apiKeyFor(provider, env),
        runCommand,
        runHarness: deps.runHarness ?? runHarness,
        harnesses,
        workerOf,
        stages,
      };
      let name = (blueprint.start as { to: string }).to;
      for (let step = 0; name !== "end" && step < MAX_STAGE_STEPS; step++) {
        const stage = stageMap[name] as Mapping;
        const record = await runStage(run, name, stage);
        if (record.outcome === "error") {
          return finish("stage-failed", `Stage "${name}" failed: ${record.error}`, {
            ...where,
            agentLog: record.agentLog,
          });
        }
        if (record.outcome === "checks-failed") {
          return finish("checks-failed", `Checks failed at ${name}.`, where);
        }
        name = nextStage(stage.to, record.output);
      }
      if (name !== "end") {
        return finish(
          "stage-failed",
          `The blueprint did not reach "end" after ${MAX_STAGE_STEPS} stage steps (stopped before "${name}").`,
          where,
        );
      }

      // 6. Triage ended the run: the ticket needs more detail.
      const last = stages[stages.length - 1] as StageRecord;
      if (last.stage === "triage" && !isReady(last.output)) {
        return finish("not-built", `The ticket needs more detail:\n${last.output.trim()}`, where);
      }

      // 7. A last look at everything the run committed.
      const outside = await branchProblems(made.path, made.baseCommit, issueNumber, run.lockCommit);
      if (outside.length > 0) {
        log.emit("check.failed", { check: "branch-paths", error: outside.join("; ") });
        const list = outside.map((p) => `  - ${p}`).join("\n");
        return finish(
          "checks-failed",
          `The branch changed files the factory may not change:\n${list}`,
          where,
        );
      }
      return finish("finished", "Every stage finished and every check passed.", where);
    },
  );
}

export function formatSummary(result: RunResult): string {
  const lines = [`[${result.status.toUpperCase()}] issue #${result.issue}`, result.message, ""];
  for (const record of result.stages) {
    const checks = record.checks.map((c) => `${c.name} ${c.ok ? "passed" : "FAILED"}`).join(", ");
    lines.push(
      `- ${record.stage} (${record.worker}, ${record.harness}), ${record.attempts} attempt(s)${checks ? `: ${checks}` : ""}`,
    );
  }
  const last = result.stages.at(-1);
  if (last?.output) lines.push("", `Last answer (${last.stage}):`, last.output);
  if (result.branch) lines.push("", `Branch: ${result.branch}`);
  if (result.worktree) lines.push(`Worktree: ${result.worktree}`);
  lines.push(`Event log: ${result.eventsFile}`);
  return lines.join("\n");
}

if (import.meta.main) {
  const issue = Number(process.argv[2]);
  if (!Number.isInteger(issue) || issue <= 0 || !sandboxAllowed(process.argv, process.env)) {
    console.error(
      [
        "Usage: npm run open-factory -- <issue number> --unsandboxed",
        "",
        "On this computer the factory runs without a sandbox: the agents can edit files in the",
        "worktree. --unsandboxed says you understand that. Inside GitHub Actions",
        "(GITHUB_ACTIONS=true) the job is a throwaway virtual machine, so the flag is not needed.",
      ].join("\n"),
    );
    process.exit(2);
  }
  const shutdown = initTelemetry({
    exporter: process.env.OTEL_TRACES_EXPORTER === "console" ? "console" : "none",
    serviceName: process.env.OTEL_SERVICE_NAME ?? "moonbeam-software-factory",
    traceContent: process.env.TRACE_CONTENT === "true",
  });
  let code = 1;
  try {
    const agent = await chooseFactoryAgent(process.env, {
      envFile: join(process.cwd(), ".env"),
      isTerminal: Boolean(process.stdin.isTTY),
    });
    const result = await runBlueprint(issue, { repoRoot: process.cwd(), agent });
    if (result.worktree && result.baseCommit) {
      result.changedFiles = await changedFilesSince(result.worktree, result.baseCommit);
    }
    console.log(formatSummary(result));
    writeReports(result);
    code = result.status === "finished" ? 0 : 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    // Still leave result.json and comment.md, so the issue says what broke.
    try {
      writeReports(crashResult(issue, process.cwd(), message));
    } catch {
      // Nothing more can be done; the exit code still reports the failure.
    }
  }
  await shutdown();
  process.exit(code);
}
