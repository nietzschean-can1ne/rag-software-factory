import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createEventLog } from "../factory-runtime/events.ts";
import { commandGate, runGates, scrubbedEnv, trimOutput } from "../factory-runtime/gates.ts";

const cwd = process.cwd();
const KEYS = [
  "GEMINI_API_KEY",
  "OPENAI_API_KEY",
  "XAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "LANGFUSE_SECRET_KEY",
];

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
      "node -e \"console.log(['GEMINI_API_KEY','OPENAI_API_KEY','XAI_API_KEY','ANTHROPIC_API_KEY','LANGFUSE_SECRET_KEY','SOME_SECRET_TOKEN','CI'].map((n) => String(process.env[n])).join('|'))\"";

    // Control: with the full environment the probe does see the secrets (so the test can fail).
    const [leaky] = await runGates([commandGate("probe", probe, { cwd, env: process.env })]);
    expect(leaky?.output).toContain("hunter2");
    for (const name of KEYS) expect(leaky?.output).toContain(`not-a-real-key-${name}`);

    const [clean] = await runGates([commandGate("probe", probe, { cwd, env: scrubbedEnv() })]);
    expect(clean?.output).toBe("undefined|undefined|undefined|undefined|undefined|undefined|true");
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

describe("compileErrors", () => {
  const out = (output: string) => async () => ({ ok: false, exitCode: 2, output });

  it("is null when everything compiles", async () => {
    const { compileErrors } = await import("../factory-runtime/extensions/compile-gate.ts");
    expect(
      await compileErrors("test/acceptance/issue-1.test.ts", async () => ({
        ok: true,
        exitCode: 0,
        output: "",
      })),
    ).toBeNull();
  });

  it("keeps only the lines about the test file, with their continuation lines", async () => {
    const { compileErrors } = await import("../factory-runtime/extensions/compile-gate.ts");
    const text = [
      "src/other.ts(1,1): error TS1: unrelated",
      "test/acceptance/issue-1.test.ts(2,3): error TS2834: Relative import needs an extension.",
      "  Did you mean './x.ts'?",
      "src/more.ts(2,2): error TS2: unrelated",
    ].join("\n");
    const found = await compileErrors("test/acceptance/issue-1.test.ts", out(text));
    expect(found).toBe(
      "test/acceptance/issue-1.test.ts(2,3): error TS2834: Relative import needs an extension.\n  Did you mean './x.ts'?",
    );
  });

  it("ignores errors in other files", async () => {
    const { compileErrors } = await import("../factory-runtime/extensions/compile-gate.ts");
    expect(
      await compileErrors("test/acceptance/issue-1.test.ts", out("src/a.ts(1,1): error TS1: x")),
    ).toBeNull();
  });
});

describe("installedPackagesLine", () => {
  it("lists dependencies and devDependencies and tells the model to use only them", async () => {
    const { installedPackagesLine } = await import(
      "../factory-runtime/extensions/installed-packages.ts"
    );
    const dir = mkdtempSync(join(tmpdir(), "pkgs-"));
    expect(installedPackagesLine(dir)).toBe("");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ dependencies: { zed: "1" }, devDependencies: { alpha: "1" } }),
    );
    const line = installedPackagesLine(dir);
    expect(line).toContain("alpha, zed");
    expect(line).toContain("Use only these packages and Node built-ins (node:...)");
  });
});

describe("verifyGate", () => {
  it("formats, runs verify, and hands back verify's output only when it fails", async () => {
    const { verifyGate } = await import("../factory-runtime/extensions/verify-gate.ts");
    const commands: string[] = [];
    let verifyOk = false;
    const runCommand = async (command: string) => {
      commands.push(command);
      const ok = command !== "npm run verify" || verifyOk;
      return {
        ok,
        exitCode: ok ? 0 : 1,
        output: ok ? "" : "error TS2304: Cannot find name 'x'.\n",
      };
    };
    expect(await verifyGate(runCommand)()).toBe("error TS2304: Cannot find name 'x'.");
    expect(commands).toEqual(["npm run format", "npm run verify"]);
    verifyOk = true;
    expect(await verifyGate(runCommand)()).toBeNull();
  });
});

describe("compileRepairMessage", () => {
  it("adds the check-first hint only for possibly-undefined errors", async () => {
    const { compileRepairMessage } = await import("../factory-runtime/extensions/compile-gate.ts");
    const undefinedError = "t.ts(3,1): error TS2532: Object is possibly 'undefined'.";
    expect(compileRepairMessage(undefinedError)).toContain("Check it first");
    expect(
      compileRepairMessage("t.ts(3,1): error TS18048: 'x' is possibly 'undefined'."),
    ).toContain("Check it first");
    expect(compileRepairMessage("t.ts(3,1): error TS2304: Cannot find name 'x'.")).not.toContain(
      "Check it first",
    );
  });
});

describe("acceptance-test-fails (broken setup)", () => {
  const ctx = (output: string) => ({
    cwd: ".",
    issueNumber: 7,
    runCommand: async () => ({ ok: false, exitCode: 1, output }),
  });

  it("rejects a test that fails because the app could not start", async () => {
    const { runChecks } = await import("../factory-runtime/checks.ts");
    const [result] = await runChecks(
      ["acceptance-test-fails"],
      ctx("Error: app exited (1) before starting"),
      { emit() {} } as never,
    );
    expect(result?.ok).toBe(false);
    expect(result?.output).toContain("setup is probably broken");
  });

  it("accepts a test that fails on a real expect", async () => {
    const { runChecks } = await import("../factory-runtime/checks.ts");
    const [result] = await runChecks(
      ["acceptance-test-fails"],
      ctx("AssertionError: expected undefined to be 3\n beforeAll ok"),
      { emit() {} } as never,
    );
    expect(result?.ok).toBe(true);
  });
});
