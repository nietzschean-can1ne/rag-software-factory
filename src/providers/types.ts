/** What every LLM (large language model) provider file offers. `src/llm.ts` is the only code that calls these. */
export interface LlmProvider {
  /** The value of `LLM_PROVIDER` that selects this provider, for example "gemini". */
  name: string;
  /** The model that turns text into vectors. The vector store records it. */
  embedModel: string;
  /** The model that writes answers. */
  chatModel: string;
  /** Throws an `AppError` with provider-specific advice when this provider cannot work (for example, no key). */
  assertReady(): void;
  /** Turns texts into vectors, one vector per text. `kind` says which side of the search the texts are. */
  embed(kind: "document" | "query", texts: string[]): Promise<number[][]>;
  /** Writes one complete (non-streamed) answer. `attributes` are extra trace details such as token counts. */
  generate(
    prompt: string,
  ): Promise<{ text: string; attributes: Record<string, number | string[]> }>;
}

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
