import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isTemporaryError, retryTemporary } from "../factory-runtime/harness.ts";
import { STATUS_LABELS, statusLabel, writeReports } from "../factory-runtime/report.ts";
import {
  BOT_LOGIN,
  decideRetry,
  type IssueComment,
  MAX_AUTO_ATTEMPTS,
  parseComments,
  runMarker,
  waitingComment,
} from "../factory-runtime/retry.ts";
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

const bot = (body: string): IssueComment => ({ author: BOT_LOGIN, body });
const report = (auto: number, main: string) => bot(`**Factory run**\n\n${runMarker(auto, main)}`);

describe("automatic retry decisions", () => {
  it("starts the first automatic try when the factory has not reported", () => {
    expect(decideRetry([], "aaa")).toEqual({ action: "run", auto: 1 });
  });

  it("counts up from the last marker, on a new main commit", () => {
    expect(decideRetry([report(0, "aaa")], "bbb")).toEqual({ action: "run", auto: 1 });
    expect(decideRetry([report(1, "aaa"), report(2, "bbb")], "ccc")).toEqual({
      action: "run",
      auto: 3,
    });
  });

  it("skips when the last attempt already used this main commit", () => {
    expect(decideRetry([report(1, "aaa")], "aaa")).toMatchObject({ action: "skip" });
  });

  it("waits for the owner after the maximum number of automatic tries", () => {
    const decision = decideRetry([report(MAX_AUTO_ATTEMPTS, "aaa")], "bbb");
    expect(decision).toEqual({ action: "wait", comment: waitingComment() });
  });

  it("stays quiet once it has said it is waiting, until a person starts a new run", () => {
    const waiting = bot(waitingComment());
    expect(decideRetry([report(3, "aaa"), waiting], "bbb")).toMatchObject({ action: "skip" });
    // A manual run writes auto=0, which resets the count.
    expect(decideRetry([report(3, "aaa"), waiting, report(0, "bbb")], "ccc")).toEqual({
      action: "run",
      auto: 1,
    });
  });

  it("ignores markers written by anyone but the bot", () => {
    const fake: IssueComment = { author: "someone", body: runMarker(3, "aaa") };
    expect(decideRetry([fake], "bbb")).toEqual({ action: "run", auto: 1 });
  });

  it("reads comments from the JSON lines gh prints", () => {
    const lines = `${JSON.stringify(bot("one"))}\n${JSON.stringify(bot("two"))}\n`;
    expect(parseComments(lines)).toEqual([bot("one"), bot("two")]);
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
    expect(labeled("factory")).toEqual({ start: true, issue: 12, auto: 0 });
    expect(labeled("factory: done")).toMatchObject({ start: false });
  });

  it("starts on an edit only for a needs-info issue, by a trusted editor", () => {
    const edited = (labels: string[], sender = { login: "author", type: "User" }, extra = {}) =>
      decideTrigger("issues", { action: "edited", sender, issue: issue(labels, extra) });
    const waiting = ["factory", "factory: needs info"];
    expect(edited(waiting)).toEqual({ start: true, issue: 12, auto: 0 });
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
    expect(comment("/factory", "OWNER")).toEqual({ start: true, issue: 12, auto: 0 });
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

  it("starts from the Run workflow button, carrying the automatic try count", () => {
    expect(decideTrigger("workflow_dispatch", { inputs: { issue: "5" } })).toEqual({
      start: true,
      issue: 5,
      auto: 0,
    });
    expect(
      decideTrigger("workflow_dispatch", { inputs: { issue: "5", auto_attempt: "2" } }),
    ).toEqual({ start: true, issue: 5, auto: 2 });
    expect(
      decideTrigger("workflow_dispatch", { inputs: { issue: "5", auto_attempt: "99" } }),
    ).toMatchObject({ auto: 0 });
    expect(decideTrigger("workflow_dispatch", { inputs: { issue: "five" } })).toMatchObject({
      start: false,
    });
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
