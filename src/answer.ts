import { trace } from "@opentelemetry/api";
import { type Settings, TOP_K } from "./config.ts";
import { assertLlmReady, embed, generate } from "./llm.ts";
import { buildPrompt, REFUSAL, toSourceRefs } from "./prompt.ts";
import { assertIndexMatches, searchChunks } from "./store.ts";
import { setContent, withSpan } from "./telemetry.ts";
import type { Answer } from "./types.ts";

/**
 * The whole RAG question flow, shared by the web server and the command line:
 * embed the question -> find the 3 closest chunks -> build the prompt -> ask the model.
 */
export async function answerQuestion(settings: Settings, question: string): Promise<Answer> {
  const root = trace.getActiveSpan();
  if (root) {
    root.setAttribute("langfuse.trace.name", "bakery-question");
    setContent(root, "langfuse.observation.input", question); // the question only
  }

  await assertLlmReady(settings); // a missing key is reported before any search or request
  await assertIndexMatches(settings);
  const [queryVector] = await embed(settings, "query", [question]);
  const chunks = await withSpan(
    "retrieval",
    {
      "gen_ai.operation.name": "retrieval",
      "langfuse.observation.type": "retriever",
      "rag.retrieval.top_k": TOP_K,
    },
    async (span) => {
      setContent(span, "langfuse.observation.input", question);
      const found = await searchChunks(settings.dbPath, queryVector as number[], TOP_K);
      const results = JSON.stringify(
        found.map((c) => ({ id: c.id, score: Math.round(c.score * 1000) / 1000 })),
      );
      span.setAttribute("rag.retrieval.results", results);
      span.setAttribute("langfuse.observation.output", results); // ids and scores, never chunk text
      if (found[0])
        span.setAttribute("rag.retrieval.top_score", Math.round(found[0].score * 1000) / 1000);
      return found;
    },
  );
  const prompt = await withSpan("prompt.build", {}, async () => buildPrompt(question, chunks));
  const text = await generate(settings, prompt);

  // A refusal cites nothing, so showing "sources" next to it would mislead the customer.
  const refused = text.includes(REFUSAL);
  const sources = refused ? [] : toSourceRefs(chunks);
  if (root) {
    root.setAttributes({ "rag.answer.refused": refused, "rag.sources.count": sources.length });
    setContent(
      root,
      "langfuse.observation.output",
      JSON.stringify({ answer: text, sources: sources.map((s) => s.id) }),
    );
  }
  return { answer: text, sources };
}
