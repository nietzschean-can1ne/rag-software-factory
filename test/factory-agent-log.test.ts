import { describe, expect, it } from "vitest";
import { redactKeys, tailLines } from "../factory-runtime/agent-log.ts";
import { issueComment } from "../factory-runtime/report.ts";
import type { RunResult } from "../factory-runtime/run.ts";

const GOOGLE_KEY = `AIza${"a1B2c3D4e5".repeat(4)}`;
const OTHER_KEY = "sk-ant-api03-abcdefghijklmnop";
const XAI_KEY = "xai-AbCdEfGhIjKlMnOpQrSt";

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
    const text = `key=${GOOGLE_KEY} and ${OTHER_KEY} and ${XAI_KEY} and hunter2-secret-value`;
    const clean = redactKeys(text, ["hunter2-secret-value"]);
    expect(clean).toBe("key=[redacted] and [redacted] and [redacted] and [redacted]");
  });

  it("leaves ordinary text alone", () => {
    expect(redactKeys("task sk-1 AIza xai-1 short")).toBe("task sk-1 AIza xai-1 short");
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
      agentLog: { stage: "write-tests", file: "write-tests.ollama.log", tail: "line a\nline b" },
    });
    expect(comment).toContain("<details>");
    expect(comment).toContain("write-tests.ollama.log");
    expect(comment).toContain("line b");
  });

  it("has no block without agent output", () => {
    expect(issueComment(base)).not.toContain("<details>");
  });
});
