import type { CheckContext } from "../checks.ts";

/**
 * Our own addition to the Open Factory Spec, not part of it: the check "spec-matches-ticket", run on
 * the spec stage (triage). The spec may state an exact status code only when the ticket states it.
 * A small model fills a gap with a guess (run 15: "other methods return 405" when the ticket never
 * mentions other methods) and every later stage then treats the guess as a requirement. A gap must be
 * a question or a stated assumption without a number. A plain text search, not a model. An answer
 * that is only questions has no spec, so it passes.
 */

type Result = { ok: boolean; output: string };

/** A 4xx or 5xx number that is not a count ("500-character windows"). */
const ERROR_CODE =
  /\b([45]\d\d)\b(?![-\s]*(?:char|token|dimension|word|byte|ms\b|second|number|item|chunk|line))/gi;
const SUCCESS_CODE = /\b(?:status|returns?|responds?)(?:\s+code)?(?:\s+with)?\s+(2\d\d)\b/gi;

/** The status codes a text states. */
export function statusCodes(text: string): Set<string> {
  const found = new Set<string>();
  for (const match of text.matchAll(ERROR_CODE)) found.add(match[1] as string);
  for (const match of text.matchAll(SUCCESS_CODE)) found.add(match[1] as string);
  return found;
}

export async function specMatchesTicket(ctx: CheckContext): Promise<Result> {
  const spec = ctx.spec ?? "";
  if (spec.trim() === "") return { ok: true, output: "" };
  // Loose on the ticket's side: any three-digit number it writes counts as stated.
  const allowed = new Set((ctx.ticketText ?? "").match(/\b[1-5]\d\d\b/g));
  const invented = [...statusCodes(spec)].filter((code) => !allowed.has(code));
  if (invented.length === 0) return { ok: true, output: "" };
  return {
    ok: false,
    output: `The spec states status code(s) ${invented.join(", ")}, but the ticket never does. Remove them: write only what the ticket says. If a case matters and the ticket is silent on it, answer with plain questions for the author instead of a spec, or write a stated assumption without a status code.`,
  };
}
