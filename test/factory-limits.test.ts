import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import type { RawIssue } from "../factory/ticket.ts";
import { runChecks } from "../factory-runtime/checks.ts";
import {
  type HarnessCall,
  isQuotaError,
  quotaMessage,
  RateLimitError,
  resolveHarness,
  retryTemporary,
} from "../factory-runtime/harness.ts";
import { runProcess } from "../factory-runtime/process.ts";
import { issueComment, usageTable, writeReports } from "../factory-runtime/report.ts";
import { decideRetry, RATE_LIMITED, runMarker } from "../factory-runtime/retry.ts";
import { runBlueprint } from "../factory-runtime/run.ts";
import { loadFactoryTree } from "../factory-runtime/spec.ts";
import { unsupportedFeatures } from "../factory-runtime/support.ts";
import { addUsage, parseHarnessOutput, type TokenUsage } from "../factory-runtime/usage.ts";
import { makeTempRepo } from "./helpers/tempRepo.ts";

const FACTORY_ROOT = new URL("../factory/", import.meta.url).pathname.replace(
  /^\/([A-Za-z]:)/,
  "$1",
);

// Shapes copied from each program's documentation (see the comments in factory-runtime/usage.ts).
const GEMINI_JSON = JSON.stringify({
  response: "All done.",
  stats: {
    models: {
      "gemini-3.5-flash-lite": {
        api: { totalRequests: 3, totalErrors: 0, totalLatencyMs: 4000 },
        tokens: { prompt: 90_000, candidates: 1_200, total: 92_000, cached: 20_000, thoughts: 800 },
      },
      "gemini-3.5-flash-lite-router": {
        tokens: { prompt: 10_000, candidates: 100, total: 10_100, cached: 0, thoughts: 0 },
      },
    },
  },
});
const CLAUDE_JSON = JSON.stringify({
  type: "result",
  subtype: "success",
  result: "Done.",
  usage: {
    input_tokens: 100,
    cache_creation_input_tokens: 2_000,
    cache_read_input_tokens: 30_000,
    output_tokens: 500,
  },
});
const CODEX_EVENTS = [
  JSON.stringify({ type: "thread.started", thread_id: "t" }),
  JSON.stringify({
    type: "turn.completed",
    usage: { input_tokens: 5_000, cached_input_tokens: 1_000, output_tokens: 200 },
  }),
  JSON.stringify({ type: "turn.completed", usage: { input_tokens: 7_000, output_tokens: 300 } }),
].join("\n");

describe("token usage parsing", () => {
  it("reads Gemini CLI stats, summing every model's prompt and answer tokens", () => {
    expect(parseHarnessOutput("gemini", GEMINI_JSON)).toEqual({
      message: "All done.",
      usage: { input: 100_000, output: 2_100 },
    });
  });

  it("reads Claude Code usage, counting cached input too", () => {
    expect(parseHarnessOutput("claude-code", CLAUDE_JSON)).toEqual({
      message: "Done.",
      usage: { input: 32_100, output: 500 },
    });
    expect(parseHarnessOutput("claude-code", `[${CLAUDE_JSON}]`).usage).toEqual({
      input: 32_100,
      output: 500,
    });
  });

  it("adds up Codex turn events", () => {
    expect(parseHarnessOutput("codex", CODEX_EVENTS).usage).toEqual({
      input: 12_000,
      output: 500,
    });
  });

  it("says unknown, never a guess, when the output has no usage", () => {
    expect(parseHarnessOutput("gemini", "plain text answer")).toEqual({
      message: "plain text answer",
      usage: null,
    });
    expect(parseHarnessOutput("gemini", JSON.stringify({ response: "hi" })).usage).toBeNull();
    expect(parseHarnessOutput("claude-code", JSON.stringify({ result: "hi" })).usage).toBeNull();
    expect(parseHarnessOutput("codex", "no events").usage).toBeNull();
  });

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

describe("stage time limit", () => {
  it("kills a program that hangs and reports the timeout", async () => {
    const started = Date.now();
    const result = await runProcess(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      cwd: ".",
      env: process.env,
      input: "",
      timeoutMs: 300,
    });
    expect(result.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it("lets a program that finishes in time return its output", async () => {
    const result = await runProcess(
      process.execPath,
      ["-e", "process.stdin.pipe(process.stdout)"],
      {
        cwd: ".",
        env: process.env,
        input: "hello",
        timeoutMs: 20_000,
      },
    );
    expect(result).toMatchObject({ code: 0, stdout: "hello", timedOut: false });
  });
});

const QUOTA_OUTPUT = `Error when talking to Gemini API
 {"error":{"code":429,"message":"Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 250000 (input tokens per minute)","status":"RESOURCE_EXHAUSTED"}}
    at GoogleGenAI.request (file:///usr/lib/node_modules/gemini/dist/index.js:1:1)`;
const harness = { type: "gemini", model: "gemini-3.5-flash-lite", auth: null } as const;

describe("rate limits", () => {
  it("recognises quota errors, and nothing else", () => {
    expect(isQuotaError(QUOTA_OUTPUT)).toBe(true);
    expect(isQuotaError("429 Too Many Requests")).toBe(true);
    expect(isQuotaError("TypeError: x is not a function")).toBe(false);
  });

  it("explains which limit and which model, in one plain sentence without a stack trace", () => {
    const message = quotaMessage(harness, QUOTA_OUTPUT);
    expect(message).toContain("gemini-3.5-flash-lite");
    expect(message).toContain("input tokens per minute");
    expect(message).toContain("250,000");
    expect(message).toContain("Try again later or use a key from another Google Cloud project");
    expect(message).not.toContain("GoogleGenAI.request");
    expect(message).not.toContain("\n");
  });

  it("retries a per-minute limit with a short wait but never a daily one", async () => {
    let calls = 0;
    const waits: number[] = [];
    const sleep = async (ms: number) => {
      waits.push(ms);
    };
    await expect(
      retryTemporary(
        async () => {
          calls++;
          throw new RateLimitError("minute", "", true);
        },
        { sleep },
      ),
    ).rejects.toThrow("minute");
    expect(calls).toBe(3);
    calls = 0;
    await expect(
      retryTemporary(
        async () => {
          calls++;
          throw new RateLimitError("day", "", false);
        },
        { sleep },
      ),
    ).rejects.toThrow("day");
    expect(calls).toBe(1);
  });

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
      env: { GEMINI_API_KEY: "k", PATH: process.env.PATH },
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

  it("reports a quota error plainly, without a stack trace, as a rate-limited run", async () => {
    const { deps } = setup(() => {
      throw new RateLimitError(
        "Quota reached on gemini-3.5-flash-lite (input tokens per minute, limit 250,000). Try again later or use a key from another Google Cloud project.",
        QUOTA_OUTPUT,
        false,
      );
    });
    const result = await runBlueprint(5, deps);
    expect(result.rateLimited).toBe(true);
    expect(result.status).toBe("stage-failed");
    const comment = issueComment(result);
    expect(comment).toContain("usage limit");
    expect(comment).toContain("Try again later or use a key from another Google Cloud project");
    expect(comment).not.toContain("GoogleGenAI");
    // The program's output stays in the event log.
    expect(readFileSync(result.eventsFile, "utf8")).toContain("GoogleGenAI.request");
    writeReports(result);
    const written = JSON.parse(
      readFileSync(join(dirname(result.eventsFile), "result.json"), "utf8"),
    );
    expect(written).toMatchObject({ label: "factory: failed", rateLimited: true });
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
