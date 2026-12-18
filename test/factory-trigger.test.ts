import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { STATUS_LABELS, statusLabel, writeReports } from "../factory-runtime/report.ts";
import type { RunResult, RunStatus } from "../factory-runtime/run.ts";
import { decideTrigger, type EventPayload, isFactoryCommand } from "../factory-runtime/trigger.ts";

describe("status labels", () => {
  it("maps every run status to exactly one label", () => {
    const expected: Record<RunStatus, string> = {
      finished: "factory: done",
      "not-built": "factory: needs info",
      "checks-failed": "factory: failed",
      "ticket-rejected": "factory: failed",
      refused: "factory: failed",
      "stage-failed": "factory: failed",
    };
    for (const [status, label] of Object.entries(expected)) {
      expect(statusLabel(status as RunStatus)).toBe(label);
      expect(STATUS_LABELS).toContain(label);
    }
  });

  it("gives the needs-info label only to a run that triage handed back", () => {
    const needsInfo = Object.values(STATUS_LABELS).filter((l) => l === "factory: needs info");
    expect(needsInfo).toHaveLength(1);
    const statuses: RunStatus[] = [
      "finished",
      "checks-failed",
      "ticket-rejected",
      "refused",
      "stage-failed",
      "not-built",
    ];
    const withNeedsInfo = statuses.filter((s) => statusLabel(s) === "factory: needs info");
    expect(withNeedsInfo).toEqual(["not-built"]);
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
  it("starts on a newly opened issue only for a trusted author and without the factory label", () => {
    const opened = (
      authorAssociation: string,
      labels: string[] = [],
      extra: Partial<NonNullable<EventPayload["issue"]>> = {},
    ) =>
      decideTrigger("issues", {
        action: "opened",
        issue: issue(labels, { author_association: authorAssociation, ...extra }),
      });

    expect(opened("OWNER")).toEqual({ start: true, issue: 12 });
    expect(opened("MEMBER")).toEqual({ start: true, issue: 12 });
    expect(opened("COLLABORATOR")).toEqual({ start: true, issue: 12 });
    expect(opened("OWNER", ["bug"])).toEqual({ start: true, issue: 12 });

    // Opening an issue already labelled `factory` also fires `issues.labeled`; skip `opened` to avoid a double run.
    expect(opened("OWNER", ["factory"])).toMatchObject({ start: false });
    expect(opened("MEMBER", ["bug", "factory"])).toMatchObject({ start: false });
    expect(opened("COLLABORATOR", ["factory"])).toMatchObject({ start: false });

    // Untrusted authors and pull requests never start the factory.
    expect(opened("NONE")).toMatchObject({ start: false });
    expect(opened("CONTRIBUTOR")).toMatchObject({ start: false });
    expect(opened("FIRST_TIME_CONTRIBUTOR")).toMatchObject({ start: false });
    expect(opened("")).toMatchObject({ start: false });
    expect(opened("OWNER", [], { pull_request: {} })).toMatchObject({ start: false });
  });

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

  it("does not start on a push to main: the retry workflow starts factory.yml by the Run workflow route instead", () => {
    expect(decideTrigger("push", {})).toMatchObject({ start: false });
  });
});

describe("the gate job's script", () => {
  it("runs with no node_modules, as in the workflow job that skips npm ci", () => {
    // A copy in the temporary folder has no node_modules above it, so any package import fails.
    const dir = mkdtempSync(join(tmpdir(), "trigger-"));
    cpSync("factory-runtime", join(dir, "factory-runtime"), { recursive: true });
    const eventPath = join(dir, "event.json");
    const outputPath = join(dir, "output.txt");
    writeFileSync(
      eventPath,
      JSON.stringify({
        action: "labeled",
        label: { name: "factory" },
        issue: { number: 7, labels: [] },
      }),
    );
    const env = {
      ...process.env,
      GITHUB_EVENT_NAME: "issues",
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_OUTPUT: outputPath,
    };
    execFileSync(process.execPath, [join(dir, "factory-runtime", "trigger.ts")], { env });
    expect(readFileSync(outputPath, "utf8")).toBe("start=true\nissue=7\n");

    const openedOutputPath = join(dir, "opened-output.txt");
    writeFileSync(
      eventPath,
      JSON.stringify({
        action: "opened",
        issue: { number: 8, author_association: "OWNER", labels: [] },
      }),
    );
    execFileSync(process.execPath, [join(dir, "factory-runtime", "trigger.ts")], {
      env: { ...env, GITHUB_OUTPUT: openedOutputPath },
    });
    expect(readFileSync(openedOutputPath, "utf8")).toBe("start=true\nissue=8\n");

    const duplicateOutputPath = join(dir, "duplicate-output.txt");
    writeFileSync(
      eventPath,
      JSON.stringify({
        action: "opened",
        issue: { number: 9, author_association: "OWNER", labels: [{ name: "factory" }] },
      }),
    );
    execFileSync(process.execPath, [join(dir, "factory-runtime", "trigger.ts")], {
      env: { ...env, GITHUB_OUTPUT: duplicateOutputPath },
    });
    expect(readFileSync(duplicateOutputPath, "utf8")).toBe("start=false\n");
  });
});
