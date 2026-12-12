import { describe, expect, it } from "vitest";
import { buildPrompt, formatSources, REFUSAL, toSourceRefs } from "../src/prompt.ts";
import type { ScoredChunk } from "../src/types.ts";

const chunks: ScoredChunk[] = [
  { id: "menu.md#0", source: "menu.md", index: 0, text: "Comet Croissant $4.50", score: 0.81234 },
  { id: "history.md#1", source: "history.md", index: 1, text: "Founded 2019", score: 0.5 },
];

describe("buildPrompt", () => {
  it("numbers the context, states the refusal rule and ends with the question", () => {
    expect(buildPrompt("How much is a croissant?", chunks)).toBe(
      [
        "You are the customer help assistant for Moonbeam Bakery.",
        "Answer the QUESTION using ONLY the CONTEXT below.",
        `If the CONTEXT does not contain the answer, reply exactly: ${REFUSAL}`,
        "Cite the context passages you used like [1] or [2].",
        "",
        "CONTEXT:",
        "[1] (menu.md)\nComet Croissant $4.50\n\n[2] (history.md)\nFounded 2019",
        "",
        "QUESTION: How much is a croissant?",
        "",
        "ANSWER:",
      ].join("\n"),
    );
  });
});

describe("sources", () => {
  it("rounds scores to three decimals", () => {
    expect(toSourceRefs(chunks)).toEqual([
      { id: "menu.md#0", source: "menu.md", score: 0.812 },
      { id: "history.md#1", source: "history.md", score: 0.5 },
    ]);
  });

  it("formats the Sources list for the command line", () => {
    expect(formatSources(toSourceRefs(chunks))).toBe(
      "[1] menu.md#0 (score 0.812)\n[2] history.md#1 (score 0.500)",
    );
  });
});
