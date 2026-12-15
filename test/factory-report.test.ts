import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  inGitHubActions,
  issueComment,
  pullRequestBody,
  sandboxAllowed,
  writeReports,
} from "../factory-runtime/report.ts";
import type { RunResult, RunStatus } from "../factory-runtime/run.ts";
import { makeTempRepo } from "./helpers/tempRepo.ts";

function result(
  status: RunStatus,
  handoff?: string,
  eventsFile = ".factory/runs/issue-7/events.jsonl",
): RunResult {
  const stages = handoff
    ? [
        {
          stage: "handoff",
          worker: "foreman",
          harness: "gemini",
          attempts: 1,
          output: handoff,
          checks: [],
        },
      ]
    : [];
  return { status, message: `message for ${status}`, issue: 7, stages, eventsFile };
}

describe("GitHub Actions detection", () => {
  it("recognises a GitHub Actions job", () => {
    expect(inGitHubActions({ GITHUB_ACTIONS: "true" })).toBe(true);
    expect(inGitHubActions({})).toBe(false);
    expect(inGitHubActions({ GITHUB_ACTIONS: "false" })).toBe(false);
  });

  it("needs --unsandboxed on a personal computer but not inside GitHub Actions", () => {
    expect(sandboxAllowed(["node", "run.ts", "7"], {})).toBe(false);
    expect(sandboxAllowed(["node", "run.ts", "7", "--unsandboxed"], {})).toBe(true);
    expect(sandboxAllowed(["node", "run.ts", "7"], { GITHUB_ACTIONS: "true" })).toBe(true);
  });
});

describe("issue comment", () => {
  it("uses the handoff report, which lists what a hand-back is missing", () => {
    const comment = issueComment(result("not-built", "- What should the page show?"));
    expect(comment).toContain("needs more detail");
    expect(comment).toContain("- What should the page show?");
  });

  it("falls back to the plain reason when no handoff report exists", () => {
    const comment = issueComment(result("checks-failed"));
    expect(comment).toContain("checks failed");
    expect(comment).toContain("message for checks-failed");
    expect(issueComment(result("stage-failed"))).toContain("message for stage-failed");
  });
});

describe("pull request body", () => {
  it("starts with Closes #N, says it is a draft, and carries the report", () => {
    const body = pullRequestBody(result("finished", "Added /api/health."));
    expect(body.startsWith("Closes #7\n")).toBe(true);
    expect(body).toContain("draft");
    expect(body).toContain("Added /api/health.");
  });
});

describe("writeReports", () => {
  it("writes a pull request file only for a finished run", () => {
    const repo = makeTempRepo({ "package.json": "{}\n" });
    const file = join(repo, ".factory/runs/issue-7/events.jsonl");
    writeReports(result("not-built", "- more detail please", file));
    const dir = join(repo, ".factory/runs/issue-7");
    expect(readFileSync(join(dir, "comment.md"), "utf8")).toContain("more detail please");
    expect(() => readFileSync(join(dir, "pull-request.md"))).toThrow();

    writeReports(result("finished", "Done.", file));
    expect(readFileSync(join(dir, "pull-request.md"), "utf8")).toContain("Closes #7");
  });
});
