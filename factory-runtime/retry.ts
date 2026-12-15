/**
 * Automatic retries: how many tries an issue has had, and whether the next push to main should
 * start another.
 *
 * The count lives in the factory's own issue comments, as a hidden marker (an HTML comment, which
 * GitHub does not show). Every run's comment ends with
 *
 *     <!-- factory-run auto=2 main=<commit> -->
 *
 * `auto` is how many automatic retries have happened since a person last started the factory
 * (a person starting it, by label, edit, /factory or the Run workflow button, means auto=0), and
 * `main` is the commit of main the run used. A run the model's usage limit stopped adds
 * `reason=rate-limited` (or `reason=model-unavailable`, when the model service was down) and does not count as a try. Only comments written by the github-actions bot
 * count, so nobody can fake a marker by pasting one into a comment.
 *
 * Used by `.github/workflows/factory-retry.yml` through the two commands at the bottom.
 */

/** At most this many automatic retries per issue, until a person starts the factory again. */
export const MAX_AUTO_ATTEMPTS = 3;

/** The login GitHub gives comments written with the workflow's built-in token. */
export const BOT_LOGIN = "github-actions[bot]";

export interface IssueComment {
  author: string;
  body: string;
}

export type RetryDecision =
  | { action: "run"; auto: number }
  | { action: "skip"; reason: string }
  /** Out of automatic tries: post `comment` once and stop. */
  | { action: "wait"; comment: string };

/** Why a run did not count as an automatic try: the model's usage limit stopped it. */
export const RATE_LIMITED = "rate-limited";

/** Why a run did not count either: the model service was down (503), which says nothing about the code. */
export const MODEL_UNAVAILABLE = "model-unavailable";

export function runMarker(auto: number, mainCommit: string, reason?: string): string {
  return `<!-- factory-run auto=${auto} main=${mainCommit}${reason ? ` reason=${reason}` : ""} -->`;
}

const WAITING_MARKER = "<!-- factory-waiting -->";
const RUN_MARKER = /<!-- factory-run auto=(\d+) main=([0-9a-f]+)(?: reason=([a-z-]+))? -->/;

export function waitingComment(): string {
  return [
    `**Factory:** I tried ${MAX_AUTO_ATTEMPTS} times automatically and it still fails, so I am waiting for the owner.`,
    "Comment `/factory` on this issue (or use *Run workflow* in the Actions tab) to try again.",
    WAITING_MARKER,
  ].join("\n\n");
}

type Marker = { kind: "run"; auto: number; main: string; reason?: string } | { kind: "waiting" };

/** The newest marker written by the bot, or undefined when the factory has never reported. */
function lastMarker(comments: IssueComment[]): Marker | undefined {
  for (const comment of [...comments].reverse()) {
    if (comment.author !== BOT_LOGIN) continue;
    const run = RUN_MARKER.exec(comment.body);
    if (run) return { kind: "run", auto: Number(run[1]), main: run[2] as string, reason: run[3] };
    if (comment.body.includes(WAITING_MARKER)) return { kind: "waiting" };
  }
  return undefined;
}

/**
 * What a push to main should do for one open issue that has the `factory: failed` label.
 * `comments` are the issue's comments, oldest first.
 */
export function decideRetry(comments: IssueComment[], mainCommit: string): RetryDecision {
  const last = lastMarker(comments);
  if (!last) return { action: "run", auto: 1 };
  if (last.kind === "waiting") return { action: "skip", reason: "already waiting for the owner" };
  if (last.main === mainCommit) {
    return { action: "skip", reason: "the last attempt already used this main commit" };
  }
  // A run stopped by the model's usage limit did not test the code, so it does not count as a try.
  const tried =
    last.reason === RATE_LIMITED || last.reason === MODEL_UNAVAILABLE
      ? Math.max(last.auto - 1, 0)
      : last.auto;
  if (tried >= MAX_AUTO_ATTEMPTS) return { action: "wait", comment: waitingComment() };
  return { action: "run", auto: tried + 1 };
}

/** Parses the lines `gh api ... --jq '.[] | {author: .user.login, body: .body}'` prints. */
export function parseComments(text: string): IssueComment[] {
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as IssueComment);
}

if (import.meta.main) {
  const [command, first, second, third] = process.argv.slice(2);
  if (command === "decide" && first) {
    // Comments as JSON lines on standard input; the decision as JSON on standard output.
    let input = "";
    for await (const part of process.stdin) input += part;
    console.log(JSON.stringify(decideRetry(parseComments(input), first)));
  } else if (command === "marker" && first && second) {
    console.log(runMarker(Number(first), second, third));
  } else {
    console.error(
      "Usage: retry.ts decide <main commit>   |   retry.ts marker <auto> <main commit> [reason]",
    );
    process.exit(2);
  }
}
