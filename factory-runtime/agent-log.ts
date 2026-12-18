import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * What the agent did, turn by turn, kept for every stage call so
 * a failed or timed-out stage can be explained. It is saved next to the event log, which the
 * workflow uploads, and the end of it is shown in the run log and in the issue comment.
 */

/** Lines printed to the Actions log when a stage fails. */
export const LOG_TAIL_LINES = 60;
/** Lines shown in the collapsed block of the issue comment. */
export const COMMENT_TAIL_LINES = 20;

const KEY_SHAPES = /AIza[0-9A-Za-z_-]{20,}|sk-[0-9A-Za-z_-]{16,}|xai-[0-9A-Za-z_-]{16,}/g;

/** Replaces anything shaped like an API key (and any exact secret value given) with "[redacted]". */
export function redactKeys(text: string, secrets: string[] = []): string {
  let result = text.replace(KEY_SHAPES, "[redacted]");
  for (const secret of secrets) {
    if (secret.length >= 8) result = result.replaceAll(secret, "[redacted]");
  }
  return result;
}

/** The last `count` non-empty lines. */
export function tailLines(text: string, count: number): string {
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "")
    .slice(-count)
    .join("\n");
}

/** Appends one line to the stage's log file as it happens. Never throws. */
export function appendAgentLog(file: string, line: string): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${redactKeys(line)}\n`);
  } catch {
    // Nothing more can be done.
  }
}

/** The saved log, or "" when there is none. */
export function readAgentLog(file: string): string {
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}
