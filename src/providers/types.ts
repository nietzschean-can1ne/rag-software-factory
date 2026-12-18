/** What every LLM (large language model) provider file offers. Providers without embeddings (Claude) leave out `embedModel` and `embed`. `src/llm.ts` is the only code that calls these. */
export interface LlmProvider {
  /** The value of `LLM_PROVIDER` that selects this provider, for example "gemini". */
  name: string;
  /** The model that writes answers. */
  chatModel: string;
  /** The model that turns text into vectors (the vector store records it). Absent when the provider has no embeddings. */
  embedModel?: string;
  /** Throws an `AppError` with provider-specific advice when this provider cannot work (for example, no key). */
  assertReady(): void | Promise<void>;
  /** Turns texts into vectors, one vector per text. `kind` says which side of the search the texts are. Absent with `embedModel`. */
  embed?(kind: "document" | "query", texts: string[]): Promise<number[][]>;
  /** Writes one complete (non-streamed) answer. `attributes` are extra trace details such as token counts. */
  generate(
    prompt: string,
  ): Promise<{ text: string; attributes: Record<string, number | string[]> }>;
}

/** Model calls give up after 3 minutes, so a stalled service cannot hang a request or a factory run. */
export const REQUEST_TIMEOUT_MS = 180_000;

/** Keeps only the trace attributes that have a value. */
export function definedAttributes(
  all: Record<string, number | string[] | undefined>,
): Record<string, number | string[]> {
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined)) as Record<
    string,
    number | string[]
  >;
}

export const num = (v: unknown) => (typeof v === "number" ? v : undefined);
