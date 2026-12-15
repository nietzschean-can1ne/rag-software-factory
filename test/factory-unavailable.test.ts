import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { RawIssue } from "../factory/ticket.ts";
import {
  countUnavailable,
  type HarnessCall,
  ModelUnavailableError,
  retryTemporary,
  UNAVAILABLE_LIMIT,
} from "../factory-runtime/harness.ts";
import { runProcess } from "../factory-runtime/process.ts";
import { issueComment, writeReports } from "../factory-runtime/report.ts";
import { decideRetry, MODEL_UNAVAILABLE, runMarker } from "../factory-runtime/retry.ts";
import { runBlueprint } from "../factory-runtime/run.ts";
import { makeTempRepo } from "./helpers/tempRepo.ts";

const FACTORY_ROOT = new URL("../factory/", import.meta.url).pathname.replace(
  /^\/([A-Za-z]:)/,
  "$1",
);

// Lines copied from the Gemini CLI output of the failed factory run for issue 22 (triage.gemini.log).
const REAL_OUTPUT = [
  `Attempt 1 failed with status 503. Retrying with backoff... _ApiError: {"error":{"message":"{\\n  \\"error\\": {\\n    \\"code\\": 503,\\n    \\"message\\": \\"This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.\\",\\n    \\"status\\": \\"UNAVAILABLE\\"\\n  }\\n}\\n","code":503,"status":"Service Unavailable"}}`,
  "  status: 503",
  "Attempt 2 failed. Retrying with backoff... Error: exception TypeError: fetch failed sending request",
  "Attempt 3 failed. Retrying with backoff... Error: exception TypeError: fetch failed sending request",
  "Attempt 4 failed with status 503. Retrying with backoff... _ApiError: UNAVAILABLE",
  "Attempt 5 failed. Retrying with backoff... Error: exception TypeError: fetch failed sending request",
].join("\n");

describe("model unavailable: detection", () => {
  it("counts each failed model call in the real output once", () => {
    expect(countUnavailable(REAL_OUTPUT)).toBe(5);
    expect(countUnavailable(REAL_OUTPUT.split("\n").slice(0, 3).join("\n"))).toBe(2);
  });

  it("ignores other output, including a quota error", () => {
    expect(
      countUnavailable("TypeError: x is not a function\nAttempt 1 failed with status 429"),
    ).toBe(0);
    expect(countUnavailable("I fetched 503 files")).toBe(0);
  });

  it("stops the program after the limit instead of waiting for the time limit", async () => {
    const line = "Attempt 1 failed with status 503. Retrying with backoff...";
    const script = `for (let i = 0; i < 10; i++) console.error(${JSON.stringify(line)}); setTimeout(() => {}, 60000);`;
    const started = Date.now();
    const result = await runProcess(process.execPath, ["-e", script], {
      cwd: process.cwd(),
      env: process.env,
      input: "",
      timeoutMs: 30_000,
      stopWhen: (out, err) => countUnavailable(`${out}\n${err}`) >= UNAVAILABLE_LIMIT,
    });
    expect(result.stopped).toBe(true);
    expect(result.timedOut).toBe(false);
    expect(Date.now() - started).toBeLessThan(20_000);
  });

  it("is not retried by the short-wait retry", async () => {
    let calls = 0;
    await expect(
      retryTemporary(
        async () => {
          calls++;
          throw new ModelUnavailableError("down", "", ["m"]);
        },
        { sleep: async () => {} },
      ),
    ).rejects.toThrow("down");
    expect(calls).toBe(1);
  });
});

describe("model unavailable: the blueprint", () => {
  function setup(agent: (model: string, stage: string) => string) {
    const repoRoot = makeTempRepo({ "package.json": "{}\n", "src/server.ts": "export {};\n" });
    const calls: { stage: string; model: string }[] = [];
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
        const stage = /^# Stage: (\S+)/m.exec(call.prompt)?.[1] ?? "?";
        calls.push({ stage, model: call.harness.model });
        return { message: agent(call.harness.model, stage), usage: { input: 10, output: 5 } };
      },
      commandRunner: () => async () => ({ ok: true, exitCode: 0, output: "ok" }),
    };
    return { deps, calls };
  }

  const down = (model: string) => {
    throw new ModelUnavailableError(
      `Gemini was unavailable (503) for model ${model}; try again later.`,
      REAL_OUTPUT,
      [model],
    );
  };

  it("reruns the stage once on the backup model and shows the model used", async () => {
    const { deps, calls } = setup((model) => {
      if (model === "gemini-3.5-flash-lite") down(model);
      return "not ready\nNEXT: handoff";
    });
    const result = await runBlueprint(5, deps);
    expect(calls.slice(0, 2)).toEqual([
      { stage: "triage", model: "gemini-3.5-flash-lite" },
      { stage: "triage", model: "gemini-3.8-flash" },
    ]);
    expect(result.modelUnavailable).toBeUndefined();
    expect(result.stages[0]?.model).toBe("gemini-3.8-flash");
    const events = readFileSync(result.eventsFile, "utf8");
    expect(events).toContain("model.fallback");
    expect(issueComment(result)).toMatch(/\| triage \| gemini-3\.8-flash \|/);
  });

  it("fails plainly and is not counted when the backup is unavailable too", async () => {
    const { deps, calls } = setup((model) => down(model));
    const result = await runBlueprint(5, deps);
    expect(calls).toHaveLength(2);
    expect(result.status).toBe("stage-failed");
    expect(result.modelUnavailable).toBe(true);
    expect(result.message).toBe(
      "Gemini was unavailable (503) for models gemini-3.5-flash-lite and gemini-3.8-flash; try again later.",
    );
    expect(issueComment(result)).toContain("model service was unavailable");
    writeReports(result);
    const written = JSON.parse(
      readFileSync(result.eventsFile.replace("events.jsonl", "result.json"), "utf8"),
    );
    expect(written).toMatchObject({ label: "factory: failed", modelUnavailable: true });
  });

  it("does not count a model-unavailable run as an automatic try", () => {
    const bot = (body: string) => ({ author: "github-actions[bot]", body });
    expect(decideRetry([bot(runMarker(2, "aaa", MODEL_UNAVAILABLE))], "bbb")).toEqual({
      action: "run",
      auto: 2,
    });
    expect(decideRetry([bot(runMarker(3, "aaa"))], "bbb")).toMatchObject({ action: "wait" });
  });
});
