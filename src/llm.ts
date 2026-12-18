import type { Settings } from "./config.ts";
import { PROVIDERS } from "./providers/index.ts";
import type { LlmProvider } from "./providers/types.ts";
import { setContent, withSpan } from "./telemetry.ts";
import { recordUsage } from "./usage.ts";

/** The provider that answers questions: `LLM_PROVIDER`. This file never names one: `src/providers/index.ts` does. */
function answerProviderFor(settings: Settings): LlmProvider {
  return PROVIDERS[settings.provider](settings);
}

/** The provider that makes vectors for search: `EMBED_PROVIDER`, normally the same as the answer provider. */
function embedProviderFor(settings: Settings): EmbeddingProvider {
  const provider = PROVIDERS[settings.embedProvider](settings);
  if (!provider.embed || !provider.embedModel) {
    // loadSettings already refuses this; the check keeps hand-built settings honest.
    throw new Error(
      `${provider.name} has no embedding model. Set EMBED_PROVIDER to another provider.`,
    );
  }
  return provider as EmbeddingProvider;
}

type EmbeddingProvider = LlmProvider & Required<Pick<LlmProvider, "embed" | "embedModel">>;

/** Stops early, with a clear message, when a chosen provider cannot work. Called before anything slow starts. */
export async function assertLlmReady(settings: Settings): Promise<void> {
  await answerProviderFor(settings).assertReady();
  await embedProviderFor(settings).assertReady();
}

/** Which provider and embedding model make the vectors. The vector store records this to spot a stale database. */
export function embedderOf(settings: Settings): { provider: string; model: string } {
  const provider = embedProviderFor(settings);
  return { provider: provider.name, model: provider.embedModel };
}

/** Turns texts into vectors with the embed provider. */
export async function embed(
  settings: Settings,
  kind: "document" | "query",
  texts: string[],
): Promise<number[][]> {
  const provider = embedProviderFor(settings);
  const vectors = await withSpan(
    `embeddings ${provider.embedModel}`,
    {
      "gen_ai.operation.name": "embeddings",
      "langfuse.observation.type": "embedding",
      "gen_ai.provider.name": provider.name,
      "gen_ai.request.model": provider.embedModel,
      "rag.embed.inputs": texts.length,
    },
    async () => provider.embed(kind, texts),
  );
  // No provider reports embedding tokens, so they are logged as unknown (null), never guessed.
  await recordUsage(settings.usageLogPath, {
    provider: provider.name,
    model: provider.embedModel,
    kind: "embed",
    inputTokens: null,
    outputTokens: null,
  });
  return vectors;
}

/** Asks the chat model for one complete (non-streamed) answer. Providers that support it use temperature 0 for repeatable answers. */
export async function generate(settings: Settings, prompt: string): Promise<string> {
  const provider = answerProviderFor(settings);
  const { answer, attributes } = await withSpan(
    `text_completion ${provider.chatModel}`,
    {
      "gen_ai.operation.name": "text_completion",
      "langfuse.observation.type": "generation",
      "langfuse.observation.metadata.provider": provider.name,
      "gen_ai.provider.name": provider.name,
      "gen_ai.request.model": provider.chatModel,
    },
    async (span) => {
      setContent(span, "langfuse.observation.input", prompt);
      const { text, attributes } = await provider.generate(prompt);
      for (const [key, value] of Object.entries(attributes)) span.setAttribute(key, value);
      const answer = text.trim();
      setContent(span, "langfuse.observation.output", answer);
      return { answer, attributes };
    },
  );
  const count = (key: string) => (typeof attributes[key] === "number" ? attributes[key] : null);
  await recordUsage(settings.usageLogPath, {
    provider: provider.name,
    model: provider.chatModel,
    kind: "generate",
    inputTokens: count("gen_ai.usage.input_tokens"),
    outputTokens: count("gen_ai.usage.output_tokens"),
  });
  return answer;
}
