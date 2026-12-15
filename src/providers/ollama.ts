import { AppError } from "../errors.ts";
import { definedAttributes, type LlmProvider, num } from "./types.ts";

const EMBED_MODEL = "nomic-embed-text";
const CHAT_MODEL = "llama3.2";

/** Ollama: local models, no key, works offline. `host` is `OLLAMA_HOST`. */
export function createOllama(host: string): LlmProvider {
  async function post(
    path: string,
    body: { model: string } & Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await fetch(`${host}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch {
      throw new AppError(
        `Cannot reach Ollama at ${host}. Start it (open the Ollama app, or run "ollama serve") and try again.`,
        503,
      );
    }
    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      const detail = typeof payload.error === "string" ? payload.error : `HTTP ${response.status}`;
      if (response.status === 404) {
        throw new AppError(
          `Ollama does not have the model "${body.model}". Run: ollama pull ${body.model}`,
          503,
        );
      }
      throw new AppError(`Ollama returned an error: ${detail}`, 502);
    }
    return payload;
  }

  return {
    name: "ollama",
    embedModel: EMBED_MODEL,
    chatModel: CHAT_MODEL,
    assertReady() {}, // Nothing to check up front: a missing server or model is reported when it is used.

    async embed(kind, texts) {
      // nomic-embed-text wants a prefix saying which side of the search the text is.
      const input = texts.map((t) => `search_${kind}: ${t}`);
      const payload = await post("/api/embed", { model: EMBED_MODEL, input });
      const embeddings = payload.embeddings;
      if (!Array.isArray(embeddings) || embeddings.length !== texts.length) {
        throw new AppError("Ollama returned an unexpected embedding response.", 502);
      }
      return embeddings as number[][];
    },

    async generate(prompt) {
      const payload = await post("/api/generate", {
        model: CHAT_MODEL,
        prompt,
        stream: false,
        options: { temperature: 0 },
      });
      if (typeof payload.response !== "string") {
        throw new AppError("Ollama returned an unexpected answer response.", 502);
      }
      const loadNs = num(payload.load_duration);
      return {
        text: payload.response,
        attributes: definedAttributes({
          "gen_ai.usage.input_tokens": num(payload.prompt_eval_count),
          "gen_ai.usage.output_tokens": num(payload.eval_count),
          "rag.ollama.load_ms": loadNs === undefined ? undefined : Math.round(loadNs / 1e6),
          "gen_ai.response.finish_reasons":
            typeof payload.done_reason === "string" ? [payload.done_reason] : undefined,
        }),
      };
    },
  };
}
