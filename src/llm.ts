import type { Span } from "@opentelemetry/api";
import {
  GEMINI_CHAT_MODEL,
  GEMINI_EMBED_DIMENSIONS,
  GEMINI_EMBED_MODEL,
  OLLAMA_CHAT_MODEL,
  OLLAMA_EMBED_MODEL,
  type Settings,
} from "./config.ts";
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

/** Gemini accepts at most 100 texts per embedding request. */
const GEMINI_BATCH_SIZE = 100;

const num = (v: unknown) => (typeof v === "number" ? v : undefined);

/** Stops early, with a clear message, when the chosen provider cannot work. Called before anything slow starts. */
export function assertModelReady(settings: Settings): void {
  if (settings.provider === "gemini" && !settings.geminiApiKey) {
    throw new AppError(
      "GEMINI_API_KEY is not set. Get a free key at https://aistudio.google.com/apikey and put it in .env " +
        "(or set MODEL_PROVIDER=ollama to use Ollama instead).",
      503,
    );
  }
}

// ---------- Ollama ----------

async function ollamaPost(
  host: string,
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

async function ollamaEmbed(host: string, kind: "document" | "query", texts: string[]) {
  // nomic-embed-text wants a prefix saying which side of the search the text is.
  const input = texts.map((t) => `search_${kind}: ${t}`);
  const payload = await ollamaPost(host, "/api/embed", { model: OLLAMA_EMBED_MODEL, input });
  const embeddings = payload.embeddings;
  if (!Array.isArray(embeddings) || embeddings.length !== texts.length) {
    throw new AppError("Ollama returned an unexpected embedding response.", 502);
  }
  return embeddings as number[][];
}

async function ollamaGenerate(host: string, prompt: string, span: Span): Promise<string> {
  const payload = await ollamaPost(host, "/api/generate", {
    model: OLLAMA_CHAT_MODEL,
    prompt,
    stream: false,
    options: { temperature: 0 },
  });
  if (typeof payload.response !== "string") {
    throw new AppError("Ollama returned an unexpected answer response.", 502);
  }
  const loadNs = num(payload.load_duration);
  const attrs = {
    "gen_ai.usage.input_tokens": num(payload.prompt_eval_count),
    "gen_ai.usage.output_tokens": num(payload.eval_count),
    "rag.ollama.load_ms": loadNs === undefined ? undefined : Math.round(loadNs / 1e6),
  };
  for (const [key, value] of Object.entries(attrs)) {
    if (value !== undefined) span.setAttribute(key, value);
  }
  if (typeof payload.done_reason === "string") {
    span.setAttribute("gen_ai.response.finish_reasons", [payload.done_reason]);
  }
  return payload.response;
}

// ---------- Gemini ----------

async function geminiPost(
  settings: Settings,
  path: string,
  body: unknown,
): Promise<Record<string, unknown>> {
  assertModelReady(settings);
  let response: Response;
  try {
    response = await fetch(`${settings.geminiBaseUrl}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": settings.geminiApiKey as string,
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw new AppError(
      "Cannot reach Gemini. Check your internet connection (or set MODEL_PROVIDER=ollama to work offline).",
      503,
    );
  }
  const payload = (await response.json().catch(() => ({}))) as {
    error?: { message?: unknown };
  } & Record<string, unknown>;
  if (!response.ok) {
    const detail =
      typeof payload.error?.message === "string"
        ? payload.error.message
        : `HTTP ${response.status}`;
    if (response.status === 401 || response.status === 403 || /api key/i.test(detail)) {
      throw new AppError(
        "Gemini did not accept the API key. Check GEMINI_API_KEY in .env (a free key comes from https://aistudio.google.com/apikey).",
        503,
      );
    }
    if (response.status === 429) {
      throw new AppError(
        "Gemini says too many requests were sent (the free tier has limits). Wait a minute and try again.",
        503,
      );
    }
    throw new AppError(`Gemini returned an error: ${detail}`, 502);
  }
  return payload;
}

async function geminiEmbed(settings: Settings, kind: "document" | "query", texts: string[]) {
  const vectors: number[][] = [];
  for (let start = 0; start < texts.length; start += GEMINI_BATCH_SIZE) {
    const batch = texts.slice(start, start + GEMINI_BATCH_SIZE);
    const payload = await geminiPost(settings, `/models/${GEMINI_EMBED_MODEL}:batchEmbedContents`, {
      requests: batch.map((text) => ({
        model: `models/${GEMINI_EMBED_MODEL}`,
        content: { parts: [{ text }] },
        taskType: kind === "document" ? "RETRIEVAL_DOCUMENT" : "RETRIEVAL_QUERY",
        outputDimensionality: GEMINI_EMBED_DIMENSIONS,
      })),
    });
    const embeddings = payload.embeddings;
    if (!Array.isArray(embeddings) || embeddings.length !== batch.length) {
      throw new AppError("Gemini returned an unexpected embedding response.", 502);
    }
    for (const item of embeddings as { values?: unknown }[]) {
      if (!Array.isArray(item.values)) {
        throw new AppError("Gemini returned an unexpected embedding response.", 502);
      }
      vectors.push(item.values as number[]);
    }
  }
  return vectors;
}

interface GeminiAnswer {
  candidates?: {
    content?: { parts?: { text?: string; thought?: boolean }[] };
    finishReason?: string;
  }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
}

async function geminiGenerate(settings: Settings, prompt: string, span: Span): Promise<string> {
  const payload = (await geminiPost(settings, `/models/${GEMINI_CHAT_MODEL}:generateContent`, {
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: { temperature: 0 },
  })) as GeminiAnswer;
  const candidate = payload.candidates?.[0];
  const text = (candidate?.content?.parts ?? [])
    .filter((part) => !part.thought)
    .map((part) => part.text ?? "")
    .join("");
  if (!text) {
    throw new AppError(
      `Gemini did not return an answer (reason: ${candidate?.finishReason ?? "unknown"}). Try rephrasing the question.`,
      502,
    );
  }
  const attrs = {
    "gen_ai.usage.input_tokens": num(payload.usageMetadata?.promptTokenCount),
    "gen_ai.usage.output_tokens": num(payload.usageMetadata?.candidatesTokenCount),
  };
  for (const [key, value] of Object.entries(attrs)) {
    if (value !== undefined) span.setAttribute(key, value);
  }
  if (candidate?.finishReason) {
    span.setAttribute("gen_ai.response.finish_reasons", [candidate.finishReason]);
  }
  return text;
}

// ---------- The two functions the rest of the app uses ----------

/** Turns texts into vectors with the chosen provider. */
export async function embed(
  settings: Settings,
  kind: "document" | "query",
  texts: string[],
): Promise<number[][]> {
  const model = settings.provider === "gemini" ? GEMINI_EMBED_MODEL : OLLAMA_EMBED_MODEL;
  return withSpan(
    `embeddings ${model}`,
    {
      "gen_ai.operation.name": "embeddings",
      "gen_ai.provider.name": settings.provider,
      "gen_ai.request.model": model,
      "rag.embed.inputs": texts.length,
    },
    async () =>
      settings.provider === "gemini"
        ? geminiEmbed(settings, kind, texts)
        : ollamaEmbed(settings.ollamaHost, kind, texts),
  );
}

/** Asks the chat model for one complete (non-streamed) answer. Temperature 0 = same prompt, same answer. */
export async function generate(settings: Settings, prompt: string): Promise<string> {
  const model = settings.provider === "gemini" ? GEMINI_CHAT_MODEL : OLLAMA_CHAT_MODEL;
  return withSpan(
    `text_completion ${model}`,
    {
      "gen_ai.operation.name": "text_completion",
      "gen_ai.provider.name": settings.provider,
      "gen_ai.request.model": model,
      "gen_ai.request.temperature": 0,
    },
    async (span) => {
      setContent(span, "langfuse.observation.input", prompt);
      const raw =
        settings.provider === "gemini"
          ? await geminiGenerate(settings, prompt, span)
          : await ollamaGenerate(settings.ollamaHost, prompt, span);
      const answer = raw.trim();
      setContent(span, "langfuse.observation.output", answer);
      return answer;
    },
  );
}
