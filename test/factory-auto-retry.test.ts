import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  chooseRetries,
  type IssueInfo,
  MAX_AUTO_RETRIES,
  RETRY_COMMENT_START,
} from "../factory-runtime/extensions/auto-retry.ts";

const bot = { login: "github-actions" };
const retryComment = { author: bot, body: `${RETRY_COMMENT_START} 1 of 2: main changed` };

function issue(number: number, labels: string[], comments: IssueInfo["comments"] = []): IssueInfo {
  return { number, labels: labels.map((name) => ({ name })), comments };
}
const failed = ["factory", "factory: failed"];

describe("automatic retry choice", () => {
  it("retries a failed factory issue and numbers the try", () => {
    const [retry] = chooseRetries([issue(5, failed)], []);
    expect(retry?.issue).toBe(5);
    expect(retry?.comment).toContain(`${RETRY_COMMENT_START} 1 of ${MAX_AUTO_RETRIES}`);
  });

  it("leaves needs-info, done and unlabelled issues alone", () => {
    const issues = [
      issue(1, ["factory", "factory: needs info"]),
      issue(2, ["factory", "factory: done"]),
      issue(3, ["factory: failed"]),
      issue(4, []),
    ];
    expect(chooseRetries(issues, [])).toEqual([]);
  });

  it("stops after the cap, counting only the workflow's own retry comments", () => {
    const second = chooseRetries([issue(5, failed, [retryComment])], []);
    expect(second[0]?.comment).toContain("2 of 2");
    const two = [
      retryComment,
      { author: { login: "github-actions[bot]" }, body: retryComment.body },
    ];
    expect(chooseRetries([issue(5, failed, two)], [])).toEqual([]);
  });

  it("ignores retry text pasted by a person", () => {
    const fake = { author: { login: "someone" }, body: retryComment.body };
    const [retry] = chooseRetries([issue(5, failed, [fake, fake, fake])], []);
    expect(retry?.comment).toContain("1 of 2");
  });

  it("skips the issue whose own factory pull request was just merged", () => {
    const issues = [issue(5, failed), issue(6, failed)];
    expect(chooseRetries(issues, ["factory/issue-5"]).map((r) => r.issue)).toEqual([6]);
    expect(chooseRetries(issues, ["feature/other", ""]).map((r) => r.issue)).toEqual([5, 6]);
  });
});

describe("the retry workflow's script", () => {
  it("runs with no node_modules, as in a job that skips npm ci", () => {
    const dir = mkdtempSync(join(tmpdir(), "auto-retry-"));
    cpSync("factory-runtime", join(dir, "factory-runtime"), { recursive: true });
    const input = JSON.stringify([issue(7, failed), issue(8, failed)]);
    const out = execFileSync(
      process.execPath,
      [join(dir, "factory-runtime", "extensions", "auto-retry.ts")],
      { input, env: { ...process.env, MERGED_BRANCHES: "factory/issue-8" } },
    ).toString();
    const lines = out.trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] as string).issue).toBe(7);
  });
});
