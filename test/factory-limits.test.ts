import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { RawIssue } from "../factory/ticket.ts";
import { runChecks } from "../factory-runtime/checks.ts";
import { type HarnessCall, resolveHarness } from "../factory-runtime/harness.ts";
import { issueComment, usageTable } from "../factory-runtime/report.ts";
import { decideRetry, RATE_LIMITED, runMarker } from "../factory-runtime/retry.ts";
import { runBlueprint } from "../factory-runtime/run.ts";
import { loadFactoryTree } from "../factory-runtime/spec.ts";
import { unsupportedFeatures } from "../factory-runtime/support.ts";
import { addUsage, type TokenUsage } from "../factory-runtime/usage.ts";
import { makeTempRepo } from "./helpers/tempRepo.ts";

const FACTORY_ROOT = new URL("../factory/", import.meta.url).pathname.replace(
  /^\/([A-Za-z]:)/,
  "$1",
);

describe("token usage", () => {
  it("keeps what is known when adding stage usage", () => {
    expect(addUsage(undefined, { input: 1, output: 2 })).toEqual({ input: 1, output: 2 });
    expect(addUsage({ input: 1, output: 2 }, { input: 3, output: 4 })).toEqual({
      input: 4,
      output: 6,
    });
    // One call without usage does not erase what the others used.
    expect(addUsage({ input: 1, output: 2 }, null)).toEqual({ input: 1, output: 2 });
    expect(addUsage(null, { input: 3, output: 4 })).toEqual({ input: 3, output: 4 });
    expect(addUsage(null, null)).toBeNull();
  });
});

const quiet = { emit: () => {}, file: "" };

describe("the token-budget check", () => {
  const ctx = { cwd: ".", issueNumber: 1, lockCommit: undefined, runCommand: async () => ({}) };
  const run = (extra: object) =>
    runChecks(["token-budget"], { ...ctx, ...extra } as never, quiet as never);

  it("fails with a clear message when over budget", async () => {
    const [result] = await run({
      stage: "implement",
      tokenBudget: 400_000,
      tokenUsage: { input: 1_200_000, output: 10 },
    });
    expect(result?.ok).toBe(false);
    expect(result?.output).toBe("implement used 1,200,000 input tokens, budget 400,000.");
  });

  it("passes within budget, and when usage is unknown (and says so)", async () => {
    const [within] = await run({ tokenBudget: 400_000, tokenUsage: { input: 1, output: 1 } });
    expect(within?.ok).toBe(true);
    const [unknown] = await run({ tokenBudget: 400_000, tokenUsage: null });
    expect(unknown?.ok).toBe(true);
    expect(unknown?.output).toContain("unknown");
  });
});

describe("retry decisions", () => {
  it("does not count a rate-limited run as an automatic try", () => {
    const bot = (body: string) => ({ author: "github-actions[bot]", body });
    // The second automatic try (auto=2) was stopped by the limit: the next push is try 2 again.
    const limited = [bot(runMarker(2, "aaa", RATE_LIMITED))];
    expect(decideRetry(limited, "bbb")).toEqual({ action: "run", auto: 2 });
    // A third try that failed normally does count, and then the factory waits.
    expect(decideRetry([bot(runMarker(3, "aaa"))], "bbb")).toMatchObject({ action: "wait" });
    // The limit on a person-started run (auto=0) leaves the first automatic try for later.
    expect(decideRetry([bot(runMarker(0, "aaa", RATE_LIMITED))], "bbb")).toEqual({
      action: "run",
      auto: 1,
    });
    // Still one try per main commit.
    expect(decideRetry(limited, "aaa")).toMatchObject({ action: "skip" });
  });
});

describe("the blueprint's limits", () => {
  const tree = loadFactoryTree(FACTORY_ROOT).tree;

  it("are accepted by the runtime, and bad values are refused", () => {
    expect(unsupportedFeatures(tree)).toEqual([]);
    const copy = structuredClone(tree);
    const stage = (
      (copy.factory as { blueprint: object }).blueprint as {
        stages: Record<string, Record<string, unknown>>;
      }
    ).stages.implement as Record<string, unknown>;
    stage["x-timeout-minutes"] = "soon";
    stage["x-checks"] = ["verify"];
    expect(unsupportedFeatures(copy).join("\n")).toMatch(/x-timeout-minutes.*whole number/);
    expect(unsupportedFeatures(copy).join("\n")).toMatch(/x-token-budget.*token-budget/);
  });

  function setup(agent: (stage: string, call: HarnessCall) => string | never) {
    const repoRoot = makeTempRepo({ "package.json": "{}\n", "src/server.ts": "export {};\n" });
    const calls: HarnessCall[] = [];
    const deps = {
      repoRoot,
      factoryRoot: FACTORY_ROOT,
      env: { PATH: process.env.PATH },
      fetchIssue: async (): Promise<RawIssue> => ({
        number: 5,
        title: "Add a health address",
        body: "I want to open /api/health and see ok.\nIt belongs in src/server.ts.",
        authorAssociation: "OWNER",
      }),
      runHarness: async (call: HarnessCall) => {
        calls.push(call);
        const stage = /^# Stage: (\S+)/m.exec(call.prompt)?.[1] ?? "?";
        const out = agent(stage, call);
        return { message: out, usage: { input: 700_000, output: 50 } as TokenUsage | null };
      },
      commandRunner: () => async () => ({ ok: true, exitCode: 0, output: "ok" }),
    };
    return { repoRoot, deps, calls };
  }

  it("hands each stage its time and turn limit, and stops a stage over its token budget", async () => {
    const { deps, calls } = setup(() => "ready\nNEXT: write-tests");
    const result = await runBlueprint(5, deps);
    // Triage is limited to 60,000 input tokens; the fake agent reports 700,000.
    // Over budget, triage goes to handoff (x-on-check-failure) to report it.
    expect(calls.map((c) => c.timeoutMs)).toEqual([10 * 60_000, 10 * 60_000]);
    expect(calls[0]?.timeoutMs).toBe(10 * 60_000);
    expect(calls[0]?.maxTurns).toBe(8);
    expect(result.status).toBe("checks-failed");
    expect(result.stages[0]?.checks[0]).toMatchObject({ name: "token-budget", ok: false });
    expect(result.stages[0]?.checks[0]?.output).toBe(
      "triage used 700,000 input tokens, budget 60,000.",
    );
    // No second attempt: it would only spend more tokens.
    expect(result.stages[0]?.attempts).toBe(1);
    expect(result.stages[0]?.usage).toEqual({ input: 700_000, output: 50 });
  });

  it("records tokens on harness.finished and shows a per-stage table", async () => {
    const { deps } = setup(() => "ready\nNEXT: handoff");
    // Raise nothing: use a fake that stays inside every budget.
    deps.runHarness = async (call: HarnessCall) => {
      const stage = /^# Stage: (\S+)/m.exec(call.prompt)?.[1];
      return {
        message: stage === "triage" ? "incomplete\nNEXT: handoff" : "Report.",
        usage: stage === "triage" ? { input: 1_000, output: 20 } : null,
      };
    };
    const result = await runBlueprint(5, deps);
    const events = readFileSync(result.eventsFile, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter((event) => event.type === "harness.finished");
    expect(events[0]).toMatchObject({ inputTokens: 1_000, outputTokens: 20, totalTokens: 1_020 });
    expect(events[1]).toMatchObject({ inputTokens: "unknown", outputTokens: "unknown" });
    const table = usageTable(result);
    expect(table).toContain("| Stage | Model | Time | Input tokens | Output tokens |");
    expect(table).toMatch(/\| triage \| \S+ \| \d+ s \| 1,000 \| 20 \|/);
    expect(table).toMatch(/\| handoff \| \S+ \| \d+ s \| unknown \| unknown \|/);
    expect(issueComment(result)).toContain(table);
  });
});

describe("worker model", () => {
  it("runs every worker on the one default model (Ollama qwen2.5-coder:14b)", () => {
    const tree = loadFactoryTree(FACTORY_ROOT).tree;
    expect(existsSync(join(FACTORY_ROOT, "..", ".geminiignore"))).toBe(true);
    for (const worker of tree.workers.keys()) {
      expect(tree.workers.get(worker)?.fields.harness).toBeUndefined();
      expect(resolveHarness(tree, worker)).toEqual({
        type: "ollama",
        model: "qwen2.5-coder:14b",
        auth: null,
      });
    }
  });
});
