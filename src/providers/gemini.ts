import type { Settings } from "../config.ts";
import { AppError } from "../errors.ts";
import { definedAttributes, type LlmProvider, num, REQUEST_TIMEOUT_MS } from "./types.ts";

// Model names from https://ai.google.dev/gemini-api/docs/models and .../embeddings (checked 2026-12-14).
const EMBED_MODEL = "gemini-embedding-001";
const CHAT_MODEL = "gemini-3.5-flash-lite";
/** Gemini embeddings default to 3072 numbers; 768 keeps the database small and matches the Ollama model. */
const EMBED_DIMENSIONS = 768;
/** Gemini accepts at most 100 texts per embedding request. */
const BATCH_SIZE = 100;

interface GeminiAnswer {
  candidates?: {
    content?: { parts?: { text?: string; thought?: boolean }[] };
    finishReason?: string;
  }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
}

/** Google Gemini. Reads `GEMINI_API_KEY`, `GEMINI_BASE_URL` (tests only), `LLM_MODEL` and `LLM_EMBED_MODEL` from the settings. */
export function createGemini(settings: Settings): LlmProvider {
  const apiKey = settings.geminiApiKey;
  const baseUrl = settings.geminiBaseUrl;
  const chatModel = settings.model ?? CHAT_MODEL;
  const embedModel = settings.embedModel ?? EMBED_MODEL;

  function assertReady(): void {
    if (!apiKey) {
      if (settings.embedProvider !== settings.provider) {
        throw new AppError(
          `GEMINI_API_KEY is not set. Document search uses Gemini embeddings because ${settings.provider} has no embedding model: ` +
            `get a free key at https://aistudio.google.com/apikey and put it in .env, ` +
            `or keep ${settings.provider} for answers and set EMBED_PROVIDER=ollama or EMBED_PROVIDER=openai.`,
          503,
        );
      }
      throw new AppError(
        "GEMINI_API_KEY is not set. Get a free key at https://aistudio.google.com/apikey and put it in .env " +
          "(or set LLM_PROVIDER to claude or ollama in .env).",
        503,
      );
    }
  }

  async function post(path: string, body: unknown): Promise<Record<string, unknown>> {
    assertReady();
    let response: Response;
    try {
      response = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": apiKey as string },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new AppError(
        "Cannot reach Gemini. Check your internet connection; a call also stops after 3 minutes (or set LLM_PROVIDER=ollama to work offline).",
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

  return {
    name: "gemini",
    chatModel,
    embedModel,
    assertReady,

    async embed(kind, texts) {
      const vectors: number[][] = [];
      for (let start = 0; start < texts.length; start += BATCH_SIZE) {
        const batch = texts.slice(start, start + BATCH_SIZE);
        const payload = await post(`/models/${embedModel}:batchEmbedContents`, {
          requests: batch.map((text) => ({
            model: `models/${embedModel}`,
            content: { parts: [{ text }] },
            taskType: kind === "document" ? "RETRIEVAL_DOCUMENT" : "RETRIEVAL_QUERY",
            outputDimensionality: EMBED_DIMENSIONS,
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
    },

    async generate(prompt) {
      const payload = (await post(`/models/${chatModel}:generateContent`, {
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
      return {
        text,
        attributes: definedAttributes({
          "gen_ai.request.temperature": 0,
          "gen_ai.usage.input_tokens": num(payload.usageMetadata?.promptTokenCount),
          "gen_ai.usage.output_tokens": num(payload.usageMetadata?.candidatesTokenCount),
          "gen_ai.response.finish_reasons": candidate?.finishReason
            ? [candidate.finishReason]
            : undefined,
        }),
      };
    },
  };
}
