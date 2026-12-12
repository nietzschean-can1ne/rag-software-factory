import type { ScoredChunk, SourceRef } from "./types.ts";

export const REFUSAL = "I don't know based on the provided documents.";

/** Numbers the chunks [1]..[n] so the model can cite them, and tells it to stay inside them. */
export function buildPrompt(question: string, chunks: readonly ScoredChunk[]): string {
  const context = chunks.map((c, i) => `[${i + 1}] (${c.source})\n${c.text}`).join("\n\n");
  return [
    "You are the customer help assistant for Moonbeam Bakery.",
    "Answer the QUESTION using ONLY the CONTEXT below.",
    `If the CONTEXT does not contain the answer, reply exactly: ${REFUSAL}`,
    "Cite the context passages you used like [1] or [2].",
    "",
    "CONTEXT:",
    context,
    "",
    `QUESTION: ${question}`,
    "",
    "ANSWER:",
  ].join("\n");
}

export function toSourceRefs(chunks: readonly ScoredChunk[]): SourceRef[] {
  return chunks.map((c) => ({
    id: c.id,
    source: c.source,
    score: Math.round(c.score * 1000) / 1000,
  }));
}

/** The "Sources" block printed by the command line, e.g. "[1] menu.md#0 (score 0.812)". */
export function formatSources(sources: readonly SourceRef[]): string {
  return sources.map((s, i) => `[${i + 1}] ${s.id} (score ${s.score.toFixed(3)})`).join("\n");
}
