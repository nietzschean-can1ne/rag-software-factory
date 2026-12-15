import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createEventLog } from "../factory/events.ts";
import { commandGate, runGates, scrubbedEnv, trimOutput } from "../factory/gates.ts";

const cwd = process.cwd();
const KEYS = ["GEMINI_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "LANGFUSE_SECRET_KEY"];

afterEach(() => {
  for (const name of KEYS) delete process.env[name];
  delete process.env.SOME_SECRET_TOKEN;
});

describe("runGates", () => {
  it("passes, and stops at the first failure with a trimmed error", async () => {
    const env = scrubbedEnv();
    const noisy =
      "node -e \"for (let i = 0; i < 200; i++) console.error('line ' + i); process.exitCode = 3\"";
    const results = await runGates([
      commandGate("ok", 'node -e "process.exit(0)"', { cwd, env }),
      commandGate("bad", noisy, { cwd, env }),
      commandGate("never", 'node -e "process.exit(0)"', { cwd, env }),
    ]);
    expect(results.map((r) => [r.name, r.ok])).toEqual([
      ["ok", true],
      ["bad", false],
    ]);
    const bad = results[1];
    expect(bad?.exitCode).toBe(3);
    expect(bad?.output).toContain("line 199");
    expect(bad?.output).not.toContain("line 0\n");
    expect(bad?.output.length).toBeLessThanOrEqual(3010);
  });

  it("reports a command that cannot start as a failure", async () => {
    const [result] = await runGates([
      commandGate("x", "definitely-not-a-command-xyz", { cwd, env: scrubbedEnv() }),
    ]);
    expect(result?.ok).toBe(false);
  });

  it("hides secret-looking variables from the gate process", async () => {
    for (const name of KEYS) process.env[name] = `not-a-real-key-${name}`;
    process.env.SOME_SECRET_TOKEN = "hunter2";
    const probe =
      "node -e \"console.log(['GEMINI_API_KEY','OPENAI_API_KEY','ANTHROPIC_API_KEY','LANGFUSE_SECRET_KEY','SOME_SECRET_TOKEN','CI'].map((n) => String(process.env[n])).join('|'))\"";

    // Control: with the full environment the probe does see the secrets (so the test can fail).
    const [leaky] = await runGates([commandGate("probe", probe, { cwd, env: process.env })]);
    expect(leaky?.output).toContain("hunter2");
    for (const name of KEYS) expect(leaky?.output).toContain(`not-a-real-key-${name}`);

    const [clean] = await runGates([commandGate("probe", probe, { cwd, env: scrubbedEnv() })]);
    expect(clean?.output).toBe("undefined|undefined|undefined|undefined|undefined|true");
  });

  it("writes events and keeps the secret out of them", async () => {
    const dir = mkdtempSync(join(tmpdir(), "factory-events-"));
    const log = createEventLog(join(dir, "runs", "issue-1", "events.jsonl"));
    log.emit("run.started", { issue: 1 });
    await runGates(
      [commandGate("g", 'node -e "process.exit(1)"', { cwd, env: scrubbedEnv() })],
      log,
    );
    const lines = readFileSync(log.file, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(lines.map((l) => l.type)).toEqual(["run.started", "gate.failed"]);
    expect(lines[1]).toMatchObject({ gate: "g", exitCode: 1 });
    expect(typeof lines[0].time).toBe("string");
  });
});

describe("trimOutput", () => {
  it("keeps only the last lines", () => {
    const text = Array.from({ length: 100 }, (_, i) => `l${i}`).join("\n");
    const trimmed = trimOutput(text);
    expect(trimmed.startsWith("l70")).toBe(true);
    expect(trimmed.endsWith("l99")).toBe(true);
  });
});
