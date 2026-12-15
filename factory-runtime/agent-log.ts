import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { TokenUsage } from "./usage.ts";

/**
 * The agent program's own output (standard output and standard error), kept for every stage call so
 * a failed or timed-out stage can be explained. It is saved next to the event log, which the
 * workflow uploads, and the end of it is shown in the run log and in the issue comment.
 */

/** Lines printed to the Actions log when a stage fails. */
export const LOG_TAIL_LINES = 60;
/** Lines shown in the collapsed block of the issue comment. */
export const COMMENT_TAIL_LINES = 20;

const KEY_SHAPES = /AIza[0-9A-Za-z_-]{20,}|sk-[0-9A-Za-z_-]{16,}/g;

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

/** Appends one attempt's output to the stage's log file, redacted. Never throws: a log must not fail a run. */
export function saveAgentLog(
  file: string,
  heading: string,
  parts: { stdout: string; stderr: string },
  secrets: string[],
): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    const body = `--- ${heading} ---\n--- stdout ---\n${parts.stdout}\n--- stderr ---\n${parts.stderr}\n`;
    appendFileSync(file, redactKeys(body, secrets));
  } catch {
    // Nothing more can be done.
  }
}

/** Appends one line to the stage's log file as it happens (the ollama loop). Never throws. */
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

/** What can be recovered from output a program wrote before it was stopped. */
export interface PartialFacts {
  /** Tokens, when the output holds a usage count. */
  usage: TokenUsage | null;
  /** How many tool calls (steps) the output shows. */
  toolCalls: number;
  /** The last tool call or step the output shows, if any. */
  lastStep: string | null;
}

const TOOL_LINE =
  /tool_use|tool_name|toolName|\b(?:tool call|calling tool|executing|running tool)\b/i;

function number(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

/**
 * Best effort. Gemini CLI's JSON output is written once, at the end, so a run that was stopped
 * often leaves nothing to read; this finds what there is: JSON event lines (tool names, token
 * counts) and plain lines that mention a tool call.
 */
export function partialFacts(output: string): PartialFacts {
  let input = 0;
  let outputTokens = 0;
  let seen = false;
  let toolCalls = 0;
  let lastStep: string | null = null;
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("---")) continue;
    let event: unknown;
    if (line.startsWith("{")) {
      try {
        event = JSON.parse(line);
      } catch {
        // Not JSON; read it as text below.
      }
    }
    if (typeof event === "object" && event !== null) {
      const e = event as Record<string, unknown>;
      const tokens = (e.stats as Record<string, unknown> | undefined)?.models;
      if (typeof tokens === "object" && tokens !== null) {
        for (const model of Object.values(tokens)) {
          const t = (model as { tokens?: Record<string, unknown> } | null)?.tokens;
          if (!t) continue;
          input += number(t.prompt);
          outputTokens += number(t.candidates) + number(t.thoughts);
          seen = true;
        }
      }
      if (typeof e.tool_name === "string" || e.type === "tool_use") {
        toolCalls++;
        lastStep = `tool ${String(e.tool_name ?? e.name ?? "call")}`;
      }
      continue;
    }
    if (TOOL_LINE.test(line)) {
      toolCalls++;
      lastStep = line.slice(0, 200);
    }
  }
  return { usage: seen ? { input, output: outputTokens } : null, toolCalls, lastStep };
}

/** A sentence for a failed stage; "" when nothing was recovered. */
export function describePartial(facts: PartialFacts): string {
  const parts: string[] = [];
  if (facts.usage) {
    parts.push(`tokens so far: ${facts.usage.input} in, ${facts.usage.output} out`);
  }
  if (facts.toolCalls > 0) parts.push(`${facts.toolCalls} tool call(s) seen`);
  if (facts.lastStep) parts.push(`last step seen: ${facts.lastStep}`);
  return parts.length > 0 ? `From the program's output so far: ${parts.join("; ")}.` : "";
}
