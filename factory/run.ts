import { execFile } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { initTelemetry, setContent, withSpan } from "../src/telemetry.ts";
import { applyEdits, askForEdits, parseEdits } from "./agent.ts";
import { pickContext } from "./context.ts";
import { createEventLog, type EventLog } from "./events.ts";
import {
  commandGate,
  type Gate,
  type GateResult,
  repoGates,
  runGates,
  scrubbedEnv,
} from "./gates.ts";
import { guardWorktree } from "./guard.ts";
import { type FactorySettings, loadFactorySettings } from "./llm.ts";
import { fetchIssue, parseTicket, type RawIssue } from "./ticket.ts";

const git = promisify(execFile);

export type RunStatus = "passed" | "ticket-rejected" | "edits-rejected" | "gates-failed";

export interface RunResult {
  status: RunStatus;
  issue: number;
  message: string;
  worktree?: string;
  changedFiles: string[];
  gates: GateResult[];
  eventsFile: string;
}

export interface RunDeps {
  repoRoot: string;
  settings: FactorySettings;
  /** Reads the issue. Tests replace this; the real one uses `gh issue view --json`. */
  fetchIssue?: (number: number) => Promise<RawIssue>;
  /** Formats files with Biome. A fix step, not a gate. Tests replace this. */
  fix?: (cwd: string, files: string[]) => Promise<void>;
  /** The repository gates run after the guard. Tests replace this with tiny commands. */
  gates?: (cwd: string, env: NodeJS.ProcessEnv) => Gate[];
  /** Environment the gates start from before scrubbing (default: this process's). */
  env?: NodeJS.ProcessEnv;
}

async function inGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await git(
    "git",
    ["-c", "user.name=software-factory", "-c", "user.email=factory@localhost", ...args],
    { cwd },
  );
  return stdout;
}

async function defaultFix(cwd: string, files: string[]): Promise<void> {
  if (files.length === 0) return;
  // Paths were checked by the guard rules (letters, digits and . _ - / only).
  const result = await commandGate("fix", `npx biome check --write ${files.join(" ")}`, {
    cwd,
    env: scrubbedEnv(),
  }).run();
  // Leftover problems are reported by the lint gate; the fix step itself never fails the run.
  void result;
}

/** One-shot run (milestone 1): ticket -> worktree -> one model call -> edits -> gates once. */
export async function runFactory(issueNumber: number, deps: RunDeps): Promise<RunResult> {
  const { repoRoot, settings } = deps;
  const log: EventLog = createEventLog(
    join(repoRoot, ".factory", "runs", `issue-${issueNumber}`, "events.jsonl"),
  );
  const finish = (
    status: RunStatus,
    message: string,
    extra: Partial<RunResult> = {},
  ): RunResult => {
    log.emit("run.finished", { status });
    return {
      status,
      issue: issueNumber,
      message,
      changedFiles: [],
      gates: [],
      eventsFile: log.file,
      ...extra,
    };
  };

  return withSpan(
    "factory.run",
    { "session.id": `issue-${issueNumber}`, "factory.issue": issueNumber },
    async () => {
      log.emit("run.started", { issue: issueNumber, model: settings.model });

      const ticketOutcome = await withSpan("factory.ticket.parse", {}, async () =>
        parseTicket(await (deps.fetchIssue ?? fetchIssue)(issueNumber)),
      );
      if (!ticketOutcome.ok) {
        log.emit("ticket.rejected", { problems: ticketOutcome.problems.join("; ") });
        return finish(
          "ticket-rejected",
          `Issue #${issueNumber} is not a complete ticket:\n${ticketOutcome.problems.map((p) => `  - ${p}`).join("\n")}`,
        );
      }
      const { ticket } = ticketOutcome;
      log.emit("ticket.accepted", { title: ticket.title });

      // A separate worktree keeps the student's own checkout untouched.
      const worktree = join(repoRoot, ".factory", "worktrees", `issue-${issueNumber}`);
      if (existsSync(worktree)) {
        throw new Error(
          `${worktree} already exists from an earlier run. Remove it first: git worktree remove --force ".factory/worktrees/issue-${issueNumber}" && git branch -D factory/issue-${issueNumber}`,
        );
      }
      mkdirSync(dirname(worktree), { recursive: true });
      await inGit(repoRoot, [
        "worktree",
        "add",
        "-b",
        `factory/issue-${issueNumber}`,
        worktree,
        "HEAD",
      ]);
      if (existsSync(join(repoRoot, "node_modules"))) {
        symlinkSync(join(repoRoot, "node_modules"), join(worktree, "node_modules"), "junction");
      }
      log.emit("worktree.created", { branch: `factory/issue-${issueNumber}` });

      // Lock the acceptance test: write it, format it, commit it. The guard diffs against this commit.
      const acceptancePath = `test/acceptance/issue-${issueNumber}.test.ts`;
      mkdirSync(join(worktree, "test", "acceptance"), { recursive: true });
      writeFileSync(join(worktree, acceptancePath), `${ticket.acceptanceTest}\n`);
      await (deps.fix ?? defaultFix)(worktree, [acceptancePath]);
      await inGit(worktree, ["add", acceptancePath]);
      await inGit(worktree, ["commit", "-m", `Lock acceptance test for issue #${issueNumber}`]);

      const attemptResult = await withSpan(
        "factory.attempt",
        { "factory.attempt": 1 },
        async () => {
          const context = pickContext(worktree, ticket, settings.contextTokens, (path, reason) =>
            log.emit("context.skipped", { path, reason }),
          );
          log.emit("context.picked", { files: context.map((file) => file.path).join(",") });

          const started = Date.now();
          const { reply, messages } = await withSpan(
            `chat ${settings.model}`,
            { "gen_ai.request.model": settings.model },
            async (span) => {
              const answer = await askForEdits(settings, ticket, context);
              span.setAttribute("gen_ai.usage.input_tokens", answer.reply.promptTokens);
              span.setAttribute("gen_ai.usage.output_tokens", answer.reply.completionTokens);
              setContent(span, "gen_ai.prompt", answer.messages.map((m) => m.content).join("\n\n"));
              setContent(span, "gen_ai.completion", answer.reply.content);
              return answer;
            },
          );
          log.emit("model.called", {
            promptTokens: reply.promptTokens,
            completionTokens: reply.completionTokens,
            latencyMs: Date.now() - started,
            messages: messages.length,
          });

          const applied = await withSpan("factory.edits.apply", {}, async (span) => {
            let outcome: ReturnType<typeof applyEdits>;
            try {
              outcome = applyEdits(worktree, parseEdits(reply.content));
            } catch (error) {
              const reason = error instanceof Error ? error.message : String(error);
              return { applied: [], refused: [{ path: "(answer)", reason }] };
            }
            for (const item of outcome.refused) {
              span.addEvent("edit.refused", { path: item.path, reason: item.reason });
              log.emit("edit.refused", { path: item.path, reason: item.reason });
            }
            if (outcome.applied.length > 0)
              log.emit("edits.applied", { files: outcome.applied.join(",") });
            return outcome;
          });
          return applied;
        },
      );

      if (attemptResult.refused.length > 0) {
        return finish(
          "edits-rejected",
          `The model's edits were not applied (nothing was changed):\n${attemptResult.refused.map((r) => `  - ${r.path}: ${r.reason}`).join("\n")}`,
          { worktree },
        );
      }

      await (deps.fix ?? defaultFix)(worktree, attemptResult.applied);

      const env = scrubbedEnv(deps.env);
      const guard: Gate = {
        name: "guard",
        run: async () => {
          const problems = await guardWorktree(worktree);
          return {
            ok: problems.length === 0,
            exitCode: problems.length === 0 ? 0 : 1,
            output: problems.join("\n"),
          };
        },
      };
      const gates = await runGates(
        [guard, ...(deps.gates ?? ((cwd, e) => repoGates({ cwd, env: e })))(worktree, env)],
        log,
      );
      const failed = gates.find((gate) => !gate.ok);
      const changedFiles = attemptResult.applied;
      if (failed) {
        return finish("gates-failed", `Gate "${failed.name}" failed:\n${failed.output}`, {
          worktree,
          changedFiles,
          gates,
        });
      }
      return finish("passed", "All gates passed. Review the change, then commit it yourself.", {
        worktree,
        changedFiles,
        gates,
      });
    },
  );
}

export function formatSummary(result: RunResult): string {
  const lines = [
    `Factory result for issue #${result.issue}: ${result.status.toUpperCase()}`,
    result.message,
  ];
  if (result.changedFiles.length > 0)
    lines.push(`Changed files:\n${result.changedFiles.map((f) => `  ${f}`).join("\n")}`);
  if (result.gates.length > 0) {
    lines.push(
      `Gates:\n${result.gates.map((g) => `  ${g.ok ? "pass" : "FAIL"}  ${g.name} (${g.durationMs} ms)`).join("\n")}`,
    );
  }
  if (result.worktree) lines.push(`Worktree: ${result.worktree}`);
  lines.push(`Event log: ${result.eventsFile}`);
  return lines.join("\n\n");
}

if (import.meta.main) {
  const issue = Number(process.argv[2]);
  if (!Number.isInteger(issue) || issue <= 0) {
    console.error("Usage: npm run factory -- <issue number>");
    process.exit(2);
  }
  const shutdown = initTelemetry({
    serviceName: process.env.OTEL_SERVICE_NAME ?? "moonbeam-software-factory",
    exporter: process.env.OTEL_TRACES_EXPORTER === "console" ? "console" : "none",
    traceContent: process.env.TRACE_CONTENT === "true",
  });
  let code = 1;
  try {
    const result = await runFactory(issue, {
      repoRoot: process.cwd(),
      settings: loadFactorySettings(),
    });
    console.log(formatSummary(result));
    code = result.status === "passed" ? 0 : 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
  } finally {
    await shutdown();
  }
  process.exit(code);
}
