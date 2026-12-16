import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isTemporaryError, retryTemporary } from "../factory-runtime/harness.ts";
import { STATUS_LABELS, statusLabel, writeReports } from "../factory-runtime/report.ts";
import type { RunResult, RunStatus } from "../factory-runtime/run.ts";
import { decideTrigger, type EventPayload, isFactoryCommand } from "../factory-runtime/trigger.ts";

describe("status labels", () => {
  it("maps every run status to exactly one label", () => {
    const expected: Record<RunStatus, string> = {
      finished: "factory: done",
      "not-built": "factory: needs info",
      "checks-failed": "factory: needs info",
      "ticket-rejected": "factory: needs info",
      refused: "factory: failed",
      "stage-failed": "factory: failed",
    };
    for (const [status, label] of Object.entries(expected)) {
      expect(statusLabel(status as RunStatus)).toBe(label);
      expect(STATUS_LABELS).toContain(label);
    }
  });

  it("writes result.json beside the comment", () => {
    const dir = mkdtempSync(join(tmpdir(), "factory-report-"));
    const result: RunResult = {
      status: "not-built",
      message: "Nothing was built",
      issue: 7,
      stages: [],
      eventsFile: join(dir, "events.jsonl"),
    };
    writeReports(result);
    expect(JSON.parse(readFileSync(join(dir, "result.json"), "utf8"))).toEqual({
      issue: 7,
      status: "not-built",
      label: "factory: needs info",
    });
  });
});

describe("/factory comment matcher", () => {
  it("matches only the exact command", () => {
    expect(isFactoryCommand("/factory")).toBe(true);
    expect(isFactoryCommand("  /factory \n")).toBe(true);
    expect(isFactoryCommand("/factory please")).toBe(false);
    expect(isFactoryCommand("please /factory")).toBe(false);
    expect(isFactoryCommand("/Factory")).toBe(false);
    expect(isFactoryCommand("")).toBe(false);
  });
});

function issue(labels: string[], overrides: Partial<NonNullable<EventPayload["issue"]>> = {}) {
  return {
    number: 12,
    user: { login: "author" },
    author_association: "OWNER",
    labels: labels.map((name) => ({ name })),
    ...overrides,
  };
}

describe("which events start the factory", () => {
  it("starts on the factory label only", () => {
    const labeled = (name: string) =>
      decideTrigger("issues", { action: "labeled", label: { name }, issue: issue([name]) });
    expect(labeled("factory")).toEqual({ start: true, issue: 12 });
    expect(labeled("factory: done")).toMatchObject({ start: false });
  });

  it("starts on an edit only for a needs-info issue, by a trusted editor", () => {
    const edited = (labels: string[], sender = { login: "author", type: "User" }, extra = {}) =>
      decideTrigger("issues", { action: "edited", sender, issue: issue(labels, extra) });
    const waiting = ["factory", "factory: needs info"];
    expect(edited(waiting)).toEqual({ start: true, issue: 12 });
    expect(edited(["factory"])).toMatchObject({ start: false });
    expect(edited(["factory: needs info"])).toMatchObject({ start: false });
    expect(
      edited(waiting, { login: "author", type: "User" }, { author_association: "NONE" }),
    ).toMatchObject({
      start: false,
    });
    expect(edited(waiting, { login: "robot", type: "Bot" })).toMatchObject({ start: false });
  });

  it("starts on /factory only from a trusted person on a labelled issue", () => {
    const comment = (body: string, association: string, labels = ["factory"], extra = {}) =>
      decideTrigger("issue_comment", {
        action: "created",
        comment: { body, author_association: association },
        issue: issue(labels, extra),
      });
    expect(comment("/factory", "OWNER")).toEqual({ start: true, issue: 12 });
    expect(comment(" /factory\n", "COLLABORATOR")).toMatchObject({ start: true });
    expect(comment("/factory", "MEMBER")).toMatchObject({ start: true });
    expect(comment("/factory", "NONE")).toMatchObject({ start: false });
    expect(comment("/factory", "CONTRIBUTOR")).toMatchObject({ start: false });
    expect(comment("/factory", "OWNER", [])).toMatchObject({ start: false });
    expect(comment("/factory now", "OWNER")).toMatchObject({ start: false });
    expect(comment("/factory", "OWNER", ["factory"], { pull_request: {} })).toMatchObject({
      start: false,
    });
  });

  it("starts from the Run workflow button with an issue number", () => {
    expect(decideTrigger("workflow_dispatch", { inputs: { issue: "5" } })).toEqual({
      start: true,
      issue: 5,
    });
    expect(decideTrigger("workflow_dispatch", { inputs: { issue: "five" } })).toMatchObject({
      start: false,
    });
  });

  it("does not start on a push to main: the automatic retry is gone", () => {
    expect(decideTrigger("push", {})).toMatchObject({ start: false });
  });
});

describe("temporary model errors", () => {
  it("recognises rate limits and network errors, but not other failures", () => {
    expect(isTemporaryError("gemini exited with code 1:\n429 Too Many Requests")).toBe(true);
    expect(isTemporaryError("RESOURCE_EXHAUSTED: quota exceeded")).toBe(true);
    expect(isTemporaryError("read ECONNRESET")).toBe(true);
    expect(isTemporaryError("getaddrinfo ENOTFOUND generativelanguage.googleapis.com")).toBe(true);
    expect(isTemporaryError("TypeError: fetch failed")).toBe(true);
    expect(isTemporaryError("API key not valid (400)")).toBe(false);
    expect(isTemporaryError("Could not start gemini")).toBe(false);
  });

  it("retries up to two times, waiting before each", async () => {
    const waits: number[] = [];
    let calls = 0;
    const result = await retryTemporary(
      async () => {
        calls++;
        if (calls < 3) throw new Error("429 rate limit");
        return "answer";
      },
      { waitsMs: [10, 20], sleep: async (ms) => void waits.push(ms) },
    );
    expect(result).toBe("answer");
    expect(calls).toBe(3);
    expect(waits).toEqual([10, 20]);
  });

  it("gives up after two retries and rethrows", async () => {
    let calls = 0;
    await expect(
      retryTemporary(
        async () => {
          calls++;
          throw new Error("ECONNRESET");
        },
        { sleep: async () => {} },
      ),
    ).rejects.toThrow("ECONNRESET");
    expect(calls).toBe(3);
  });

  it("does not retry other errors", async () => {
    let calls = 0;
    await expect(
      retryTemporary(
        async () => {
          calls++;
          throw new Error("API key not valid");
        },
        { sleep: async () => {} },
      ),
    ).rejects.toThrow("API key not valid");
    expect(calls).toBe(1);
  });
});
