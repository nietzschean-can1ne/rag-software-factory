import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  describePartial,
  partialFacts,
  redactKeys,
  saveAgentLog,
  tailLines,
} from "../factory-runtime/agent-log.ts";
import { runHarness } from "../factory-runtime/harness.ts";
import { issueComment } from "../factory-runtime/report.ts";
import type { RunResult } from "../factory-runtime/run.ts";

const GOOGLE_KEY = `AIza${"a1B2c3D4e5".repeat(4)}`;
const OTHER_KEY = "sk-ant-api03-abcdefghijklmnop";

describe("tailLines", () => {
  it("keeps the last lines and drops blank ones", () => {
    const text = ["one", "", "two", "three", "", "four"].join("\n");
    expect(tailLines(text, 2)).toBe("three\nfour");
    expect(tailLines("a\r\nb\r\n", 5)).toBe("a\nb");
    expect(tailLines("", 5)).toBe("");
  });
});

describe("redactKeys", () => {
  it("hides key-shaped text and exact secrets", () => {
    const text = `key=${GOOGLE_KEY} and ${OTHER_KEY} and hunter2-secret-value`;
    const clean = redactKeys(text, ["hunter2-secret-value"]);
    expect(clean).toBe("key=[redacted] and [redacted] and [redacted]");
  });

  it("leaves ordinary text alone", () => {
    expect(redactKeys("task sk-1 AIza short")).toBe("task sk-1 AIza short");
  });
});

describe("partialFacts", () => {
  it("finds token counts, tool calls and the last step in event lines", () => {
    const output = [
      JSON.stringify({ type: "tool_use", tool_name: "read_file" }),
      JSON.stringify({ type: "tool_use", tool_name: "run_shell_command" }),
      JSON.stringify({
        stats: { models: { m: { tokens: { prompt: 10, candidates: 2, thoughts: 3 } } } },
      }),
    ].join("\n");
    const facts = partialFacts(output);
    expect(facts).toEqual({
      usage: { input: 10, output: 5 },
      toolCalls: 2,
      lastStep: "tool run_shell_command",
    });
    expect(describePartial(facts)).toContain("last step seen: tool run_shell_command");
  });

  it("finds a plain-text tool line, and reports nothing for silent output", () => {
    expect(partialFacts("thinking\nExecuting tool write_file\n").lastStep).toBe(
      "Executing tool write_file",
    );
    const none = partialFacts("");
    expect(none).toEqual({ usage: null, toolCalls: 0, lastStep: null });
    expect(describePartial(none)).toBe("");
  });
});

describe("saveAgentLog", () => {
  it("appends attempts and redacts keys", () => {
    const file = join(mkdtempSync(join(tmpdir(), "agent-log-")), "sub", "s.gemini.log");
    saveAgentLog(file, "first", { stdout: `out ${GOOGLE_KEY}`, stderr: "err" }, []);
    saveAgentLog(file, "second", { stdout: "", stderr: "more" }, []);
    const text = readFileSync(file, "utf8");
    expect(text).toContain("--- first ---");
    expect(text).toContain("--- second ---");
    expect(text).toContain("out [redacted]");
    expect(text).not.toContain(GOOGLE_KEY);
  });
});

describe("issue comment", () => {
  const base: RunResult = {
    status: "stage-failed",
    message: 'Stage "write-tests" failed: timed out',
    issue: 22,
    stages: [],
    eventsFile: "events.jsonl",
  };

  it("has a collapsed block with the agent output when a stage failed", () => {
    const comment = issueComment({
      ...base,
      agentLog: { stage: "write-tests", file: "write-tests.gemini.log", tail: "line a\nline b" },
    });
    expect(comment).toContain("<details>");
    expect(comment).toContain("write-tests.gemini.log");
    expect(comment).toContain("line b");
  });

  it("has no block without agent output", () => {
    expect(issueComment(base)).not.toContain("<details>");
  });
});

describe("a stopped program", () => {
  it("still leaves its redacted output in the log file and recovers the last step", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fake-gemini-"));
    writeFileSync(
      join(dir, "gemini.js"),
      [
        `console.log(${JSON.stringify(JSON.stringify({ type: "tool_use", tool_name: "run_shell_command" }))});`,
        `console.error("auth ${GOOGLE_KEY}");`,
        "setInterval(() => {}, 1000);",
      ].join("\n"),
    );
    if (process.platform === "win32") {
      writeFileSync(join(dir, "gemini.cmd"), `@node "%~dp0gemini.js" %*\r\n`);
    } else {
      writeFileSync(join(dir, "gemini"), `#!/bin/sh\nexec node "$(dirname "$0")/gemini.js" "$@"\n`);
      chmodSync(join(dir, "gemini"), 0o755);
    }
    const pathName = Object.keys(process.env).find((k) => k.toLowerCase() === "path") ?? "PATH";
    const logFile = join(dir, "logs", "write-tests.gemini.log");

    await expect(
      runHarness({
        harness: { type: "gemini", model: "", auth: null },
        prompt: "hello",
        cwd: dir,
        env: {
          ...process.env,
          [pathName]: `${dir}${delimiter}${process.env[pathName] ?? ""}`,
          GEMINI_API_KEY: GOOGLE_KEY,
        },
        timeoutMs: 2_000,
        logFile,
      }),
    ).rejects.toThrow(/timed out/);

    const text = readFileSync(logFile, "utf8");
    expect(text).toContain("timed out");
    expect(text).toContain("[redacted]");
    expect(text).not.toContain(GOOGLE_KEY);
    expect(partialFacts(text).lastStep).toBe("tool run_shell_command");
  }, 20_000);
});
