/**
 * Token usage of one agent call, counted by the Ollama loop.
 * `null` means the model did not say: it is shown as "unknown", never guessed.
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
  /** Claude Code only (claude-code-agent.ts): the session to resume, the turns taken, and the API price it reports. */
  sessionId?: string;
  turns?: number;
  /** What the session would cost at API prices so far (a running total over a resumed session). Never billed on a subscription login. */
  apiPriceUsd?: number;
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
