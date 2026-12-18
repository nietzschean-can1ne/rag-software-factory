/**
 * Decides whether a GitHub event should start the factory, and for which issue. The workflow's
 * first job (`gate` in .github/workflows/factory.yml) runs this on every event it listens to.
 *
 * The event text (issue and comment bodies) is only ever compared, never run: this file reads the
 * event file GitHub writes, so no issue or comment text goes through a shell command.
 *
 * The gate job runs this without `npm ci`, so this file may import only Node built-ins (and files
 * that do the same). test/factory-trigger.test.ts fails if that stops being true.
 */
import { appendFileSync, readFileSync } from "node:fs";

/** Tickets start work that runs code, so only trusted authors count (decision OF9). */
export const TRUSTED_AUTHORS = ["OWNER", "MEMBER", "COLLABORATOR"];

/** The parts of GitHub's event payload this file reads. */
export interface EventPayload {
  action?: string;
  label?: { name: string };
  sender?: { login: string; type: string };
  issue?: {
    number: number;
    user: { login: string };
    author_association: string;
    labels: { name: string }[];
    pull_request?: unknown;
  };
  comment?: { body: string; author_association: string };
  inputs?: { issue?: string };
}

export type Trigger = { start: true; issue: number } | { start: false; reason: string };

/** A comment that asks for a run: exactly `/factory`, ignoring spaces and blank lines around it. */
export function isFactoryCommand(body: string): boolean {
  return body.trim() === "/factory";
}

const no = (reason: string): Trigger => ({ start: false, reason });

function hasLabel(issue: { labels?: { name: string }[] }, name: string): boolean {
  return issue.labels?.some((label) => label.name === name) ?? false;
}

export function decideTrigger(eventName: string, payload: EventPayload): Trigger {
  const { issue } = payload;

  if (eventName === "workflow_dispatch") {
    // The Run workflow button (people with write access only).
    const number = Number(payload.inputs?.issue);
    if (!Number.isInteger(number) || number <= 0) return no("the issue input is not a number");
    return { start: true, issue: number };
  }

  if (!issue || issue.pull_request) return no("not an issue");

  if (eventName === "issues" && payload.action === "opened") {
    // When an issue is opened already carrying the `factory` label, GitHub also sends an
    // `issues.labeled` event. Skip `opened` so the `labeled` event starts the factory once.
    if (hasLabel(issue, "factory")) {
      return no("already labelled factory (the labeled event starts the run)");
    }
    if (!TRUSTED_AUTHORS.includes(issue.author_association)) {
      return no("the author is not a trusted person");
    }
    return { start: true, issue: issue.number };
  }

  if (eventName === "issues" && payload.action === "labeled") {
    // GitHub lets only people with write access add labels.
    if (payload.label?.name !== "factory") return no("not the factory label");
    return { start: true, issue: issue.number };
  }

  if (eventName === "issues" && payload.action === "edited") {
    // Fixing a ticket the factory handed back. The editor is the issue's author (who must be
    // trusted) or someone who may edit other people's issues (triage access or more, the same
    // people who can add the label). Bots do not count.
    if (!hasLabel(issue, "factory") || !hasLabel(issue, "factory: needs info")) {
      return no("the issue is not waiting for more information");
    }
    if (payload.sender?.type !== "User") return no("the editor is not a person");
    if (
      payload.sender.login === issue.user.login &&
      !TRUSTED_AUTHORS.includes(issue.author_association)
    ) {
      return no("the author is not a trusted person");
    }
    return { start: true, issue: issue.number };
  }

  if (eventName === "issue_comment" && payload.action === "created") {
    if (!payload.comment || !isFactoryCommand(payload.comment.body)) return no("not /factory");
    if (!hasLabel(issue, "factory")) return no("the issue has no factory label");
    if (!TRUSTED_AUTHORS.includes(payload.comment.author_association)) {
      return no("the commenter is not trusted");
    }
    return { start: true, issue: issue.number };
  }

  return no("event not handled");
}

if (import.meta.main) {
  const { GITHUB_EVENT_NAME, GITHUB_EVENT_PATH, GITHUB_OUTPUT } = process.env;
  if (!GITHUB_EVENT_NAME || !GITHUB_EVENT_PATH) {
    console.error(
      "Run this inside GitHub Actions (it reads GITHUB_EVENT_NAME and GITHUB_EVENT_PATH).",
    );
    process.exit(2);
  }
  const payload = JSON.parse(readFileSync(GITHUB_EVENT_PATH, "utf8")) as EventPayload;
  const trigger = decideTrigger(GITHUB_EVENT_NAME, payload);
  console.log(
    trigger.start
      ? `Starting a run for issue #${trigger.issue}`
      : `Not starting: ${trigger.reason}`,
  );
  const lines = trigger.start ? [`start=true`, `issue=${trigger.issue}`] : [`start=false`];
  if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, `${lines.join("\n")}\n`);
}
