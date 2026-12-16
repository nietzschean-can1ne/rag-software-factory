/**
 * Our own addition to the Open Factory Spec, not part of it: a stage with several outgoing edges
 * must end its answer with a line `NEXT: <stage>`. Small models often forget it, so when the answer
 * names no valid next stage the agent loop asks once more in the same conversation, with a short
 * reminder, before the run gives up.
 */

/** The short follow-up sent once when an answer names no valid next stage. */
export function nextStageReminder(edges: string | { stage: string }[]): string {
  if (typeof edges === "string") return "";
  const names = edges.map((edge) => edge.stage).join(", ");
  return `End with exactly one line: NEXT: <one of the allowed stages: ${names}>`;
}

/** The agent loop's `repair` option: accept the answer when `chooses` finds a next stage in it. */
export function missingNextRepair(
  edges: string | { stage: string }[],
  chooses: (answer: string) => boolean,
): { accepts: (answer: string) => boolean; ask: string } {
  return { accepts: chooses, ask: nextStageReminder(edges) };
}
