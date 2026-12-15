import type { HarnessType } from "./harness.ts";

/**
 * Token usage of one agent call, read from the agent program's machine-readable output.
 * `null` means the program did not say: it is shown as "unknown", never guessed.
 */
export interface TokenUsage {
  /** Every token sent to the model, summed over all its requests (cached tokens included). */
  input: number;
  /** Every token the model produced, thinking tokens included. */
  output: number;
}

/** What one agent call gave back: the agent's final message and what it cost in tokens. */
export interface HarnessResult {
  message: string;
  usage: TokenUsage | null;
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Gemini CLI `--output-format json` (https://geminicli.com/docs/cli/headless/): one object with
 * `response`, `stats` and, on failure, `error`. `stats.models.<model>.tokens` holds, per model,
 * `prompt` (all input tokens, cached ones included), `candidates` (answer) and `thoughts`.
 */
function parseGemini(stdout: string): HarnessResult | undefined {
  const json = parseJson(stdout.trim());
  if (!isObject(json)) return undefined;
  const message = typeof json.response === "string" ? json.response : "";
  const stats = isObject(json.stats) ? json.stats : undefined;
  const models = stats && isObject(stats.models) ? Object.values(stats.models) : [];
  let input = 0;
  let output = 0;
  let seen = false;
  for (const model of models) {
    const tokens = isObject(model) && isObject(model.tokens) ? model.tokens : undefined;
    if (!tokens) continue;
    const prompt = count(tokens.prompt) ?? (count(tokens.input) ?? 0) + (count(tokens.cached) ?? 0);
    input += prompt;
    output += (count(tokens.candidates) ?? 0) + (count(tokens.thoughts) ?? 0);
    seen = true;
  }
  return { message, usage: seen ? { input, output } : null };
}

/**
 * Claude Code `--output-format json` (https://code.claude.com/docs/en/headless): a `result` object
 * (or an array of messages that ends in one) with `result` and `usage`. Cached input is reported
 * separately from `input_tokens`, so all three input counters are added.
 */
function parseClaude(stdout: string): HarnessResult | undefined {
  let json = parseJson(stdout.trim());
  if (Array.isArray(json)) json = json.find((m) => isObject(m) && m.type === "result");
  if (!isObject(json)) return undefined;
  const message = typeof json.result === "string" ? json.result : "";
  const usage = isObject(json.usage) ? json.usage : undefined;
  const input = usage
    ? (count(usage.input_tokens) ?? 0) +
      (count(usage.cache_read_input_tokens) ?? 0) +
      (count(usage.cache_creation_input_tokens) ?? 0)
    : undefined;
  const output = usage ? count(usage.output_tokens) : undefined;
  return {
    message,
    usage: input === undefined || output === undefined ? null : { input, output },
  };
}

/**
 * Codex CLI `exec --json` (https://developers.openai.com/codex/noninteractive): one JSON event per
 * line. Every `turn.completed` event carries that turn's `usage`; they are added up. The final
 * message comes from `--output-last-message`, not from here.
 */
function parseCodex(stdout: string): HarnessResult | undefined {
  let input = 0;
  let output = 0;
  let seen = false;
  for (const line of stdout.split("\n")) {
    const event = parseJson(line.trim());
    if (!isObject(event) || event.type !== "turn.completed" || !isObject(event.usage)) continue;
    input += count(event.usage.input_tokens) ?? 0;
    output += count(event.usage.output_tokens) ?? 0;
    seen = true;
  }
  return seen ? { message: "", usage: { input, output } } : undefined;
}

/**
 * Reads an agent program's standard output. When the output is not the expected JSON (the program
 * crashed, or a different version prints something else) the text itself is the message and the
 * usage is unknown.
 */
export function parseHarnessOutput(type: HarnessType, stdout: string): HarnessResult {
  const parsed =
    type === "gemini"
      ? parseGemini(stdout)
      : type === "claude-code"
        ? parseClaude(stdout)
        : parseCodex(stdout);
  return parsed ?? { message: stdout, usage: null };
}

/**
 * Adds up the usage of several calls. A call with no usage adds nothing, so the sum is what the
 * known calls used (a lower bound); it is unknown only when no call reported usage.
 */
export function addUsage(
  total: TokenUsage | null | undefined,
  next: TokenUsage | null,
): TokenUsage | null {
  if (total === undefined) return next;
  if (total === null) return next;
  if (next === null) return total;
  return { input: total.input + next.input, output: total.output + next.output };
}

/** "1,234,567", or "unknown". */
export function formatTokens(value: number | null | undefined): string {
  return value === undefined || value === null ? "unknown" : value.toLocaleString("en-US");
}
