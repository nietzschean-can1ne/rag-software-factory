import { CHAT_MODEL, EMBED_MODEL } from "./config.ts";
import { setContent, withSpan } from "./telemetry.ts";

/** An error whose message is safe and useful to show to the person using the app. */
export class AppError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "AppError";
    this.status = status;
  }
}

async function post(host: string, path: string, body: unknown): Promise<Record<string, unknown>> {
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
    const model = (body as { model: string }).model;
    if (response.status === 404) {
      throw new AppError(
        `Ollama does not have the model "${model}". Run: ollama pull ${model}`,
        503,
      );
    }
    throw new AppError(`Ollama returned an error: ${detail}`, 502);
  }
  return payload;
}

/** Turns texts into vectors. nomic-embed-text wants a prefix saying which side of the search it is. */
export async function embed(
  host: string,
  kind: "document" | "query",
  texts: string[],
): Promise<number[][]> {
  return withSpan(
    `embeddings ${EMBED_MODEL}`,
    {
      "gen_ai.operation.name": "embeddings",
      "gen_ai.provider.name": "ollama",
      "gen_ai.request.model": EMBED_MODEL,
      "rag.embed.inputs": texts.length,
    },
    async () => {
      const input = texts.map((t) => `search_${kind}: ${t}`);
      const payload = await post(host, "/api/embed", { model: EMBED_MODEL, input });
      const embeddings = payload.embeddings;
      if (!Array.isArray(embeddings) || embeddings.length !== texts.length) {
        throw new AppError("Ollama returned an unexpected embedding response.", 502);
      }
      return embeddings as number[][];
    },
  );
}

/** Asks the chat model for one complete (non-streamed) answer. Temperature 0 = same prompt, same answer. */
export async function generate(host: string, prompt: string): Promise<string> {
  return withSpan(
    `text_completion ${CHAT_MODEL}`,
    {
      "gen_ai.operation.name": "text_completion",
      "gen_ai.provider.name": "ollama",
      "gen_ai.request.model": CHAT_MODEL,
      "gen_ai.request.temperature": 0,
    },
    async (span) => {
      setContent(span, "langfuse.observation.input", prompt);
      const payload = await post(host, "/api/generate", {
        model: CHAT_MODEL,
        prompt,
        stream: false,
        options: { temperature: 0 },
      });
      if (typeof payload.response !== "string") {
        throw new AppError("Ollama returned an unexpected answer response.", 502);
      }
      const num = (v: unknown) => (typeof v === "number" ? v : undefined);
      const attrs = {
        "gen_ai.usage.input_tokens": num(payload.prompt_eval_count),
        "gen_ai.usage.output_tokens": num(payload.eval_count),
        "rag.ollama.load_ms":
          num(payload.load_duration) === undefined
            ? undefined
            : Math.round((num(payload.load_duration) as number) / 1e6),
      };
      for (const [key, value] of Object.entries(attrs)) {
        if (value !== undefined) span.setAttribute(key, value);
      }
      if (typeof payload.done_reason === "string") {
        span.setAttribute("gen_ai.response.finish_reasons", [payload.done_reason]);
      }
      const answer = payload.response.trim();
      setContent(span, "langfuse.observation.output", answer);
      return answer;
    },
  );
}
