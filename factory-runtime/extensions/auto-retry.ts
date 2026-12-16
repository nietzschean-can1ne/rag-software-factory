/**
 * Our own addition to the Open Factory Spec, not part of it: when main changes, an issue the
 * factory could not finish gets another try on the new code, without anyone commenting /factory.
 *
 * The rules, all in this file:
 *   - only open issues labelled `factory` and `factory: failed` (never `factory: needs info`:
 *     those wait for a person to add detail),
 *   - at most MAX_AUTO_RETRIES automatic retries per issue, ever. The count is the number of
 *     comments the workflow itself posted that start with RETRY_COMMENT_START, so anyone can
 *     see it on the issue. A person can still comment /factory as often as they like,
 *   - skip the issue whose own factory pull request (branch `factory/issue-N`) was just merged.
 *
 * `.github/workflows/factory-retry.yml` runs this before `npm ci`, so it imports only Node built-ins.
 * Input on stdin: the JSON of `gh issue list --json number,labels,comments`. The merged branch
 * names come from the MERGED_BRANCHES environment variable, one per line. Output: one JSON line
 * per issue to retry, `{"issue": 12, "comment": "..."}`; the workflow starts factory.yml for it
 * (the same workflow and the same per-issue queue as every other way of starting a run) and
 * posts the comment.
 */

import { readFileSync } from "node:fs";

export const MAX_AUTO_RETRIES = 2;

/** Every comment announcing an automatic retry starts with this text; counting them is the count. */
export const RETRY_COMMENT_START = "**Factory:** automatic retry";

/** The login of comments written with the workflow's built-in token (`gh` omits the `[bot]`). */
const BOT_LOGINS = ["github-actions", "github-actions[bot]"];

export interface IssueInfo {
  number: number;
  labels: { name: string }[];
  comments: { author?: { login: string } | null; body: string }[];
}

export interface Retry {
  issue: number;
  comment: string;
}

/** Issue numbers whose factory pull request is one of the merged branches. */
function mergedIssues(branches: string[]): number[] {
  return branches.flatMap((branch) => {
    const match = /^factory\/issue-(\d+)$/.exec(branch.trim());
    return match ? [Number(match[1])] : [];
  });
}

export function chooseRetries(issues: IssueInfo[], mergedBranches: string[]): Retry[] {
  const merged = mergedIssues(mergedBranches);
  const retries: Retry[] = [];
  for (const issue of issues) {
    const has = (name: string) => issue.labels.some((label) => label.name === name);
    if (!has("factory") || !has("factory: failed")) continue;
    if (merged.includes(issue.number)) continue;
    // Only the workflow's own comments count: nobody can fake a try by pasting the words.
    const used = issue.comments.filter(
      (c) => BOT_LOGINS.includes(c.author?.login ?? "") && c.body.startsWith(RETRY_COMMENT_START),
    ).length;
    if (used >= MAX_AUTO_RETRIES) continue;
    retries.push({
      issue: issue.number,
      comment: `${RETRY_COMMENT_START} ${used + 1} of ${MAX_AUTO_RETRIES}: main changed, so the factory is trying this issue again on the new code. After ${MAX_AUTO_RETRIES} automatic retries it waits for a person: comment \`/factory\` to run it again.`,
    });
  }
  return retries;
}

if (import.meta.main) {
  const issues = JSON.parse(readFileSync(0, "utf8")) as IssueInfo[];
  const merged = (process.env.MERGED_BRANCHES ?? "").split("\n");
  for (const retry of chooseRetries(issues, merged)) console.log(JSON.stringify(retry));
}
