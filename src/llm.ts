import type { Settings } from "./config.ts";
import { PROVIDERS } from "./providers/index.ts";
import type { LlmProvider } from "./providers/types.ts";
import { setContent, withSpan } from "./telemetry.ts";

/** The LLM (large language model) provider the settings ask for. This file never names one: `src/providers/index.ts` does. */
function providerFor(settings: Settings): LlmProvider {
  return PROVIDERS[settings.provider](settings);
}

/** Stops early, with a clear message, when the chosen provider cannot work. Called before anything slow starts. */
export function assertLlmReady(settings: Settings): void {
  providerFor(settings).assertReady();
}

/** Which provider and embedding model make the vectors. The vector store records this to spot a stale database. */
export function embedderOf(settings: Settings): { provider: string; model: string } {
  const provider = providerFor(settings);
  return { provider: provider.name, model: provider.embedModel };
}

/** Turns texts into vectors with the chosen provider. */
export async function embed(
  settings: Settings,
  kind: "document" | "query",
  texts: string[],
): Promise<number[][]> {
  const provider = providerFor(settings);
  return withSpan(
    `embeddings ${provider.embedModel}`,
    {
      "gen_ai.operation.name": "embeddings",
      "gen_ai.provider.name": provider.name,
      "gen_ai.request.model": provider.embedModel,
      "rag.embed.inputs": texts.length,
    },
    async () => provider.embed(kind, texts),
  );
}

/** Asks the chat model for one complete (non-streamed) answer. Temperature 0 = same prompt, same answer. */
export async function generate(settings: Settings, prompt: string): Promise<string> {
  const provider = providerFor(settings);
  return withSpan(
    `text_completion ${provider.chatModel}`,
    {
      "gen_ai.operation.name": "text_completion",
      "gen_ai.provider.name": provider.name,
      "gen_ai.request.model": provider.chatModel,
      "gen_ai.request.temperature": 0,
    },
    async (span) => {
      setContent(span, "langfuse.observation.input", prompt);
      const { text, attributes } = await provider.generate(prompt);
      for (const [key, value] of Object.entries(attributes)) span.setAttribute(key, value);
      const answer = text.trim();
      setContent(span, "langfuse.observation.output", answer);
      return answer;
    },
  );
}
