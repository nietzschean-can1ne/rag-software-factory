import type { Settings } from "../config.ts";
import { AppError } from "../errors.ts";
import { definedAttributes, type LlmProvider, num, REQUEST_TIMEOUT_MS } from "./types.ts";

// Models from https://developers.openai.com/api/docs/models and .../guides/embeddings (checked 2026-12-15).
const EMBED_MODEL = "text-embedding-3-small";
const CHAT_MODEL = "gpt-6-luna";
/** `text-embedding-3` models can shorten their vectors; 768 matches the database (and the other providers). */
const EMBED_DIMENSIONS = 768;
/** OpenAI accepts at most 2048 inputs per embedding request. */
const BATCH_SIZE = 2048;

interface OpenAiAnswer {
  choices?: { message?: { content?: unknown }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

/** OpenAI. Reads `OPENAI_API_KEY`, `OPENAI_BASE_URL` (tests only), `LLM_MODEL` and `LLM_EMBED_MODEL` from the settings. */
export function createOpenAi(settings: Settings): LlmProvider {
  const apiKey = settings.openaiApiKey;
  const chatModel = settings.model ?? CHAT_MODEL;
  const embedModel = settings.embedModel ?? EMBED_MODEL;

  function assertReady(): void {
    if (!apiKey) {
      if (settings.embedProvider !== settings.provider) {
        throw new AppError(
          `OPENAI_API_KEY is not set. Document search is set to OpenAI embeddings while ${settings.provider} answers questions: ` +
            `create a key at https://platform.openai.com/api-keys and put it in .env, ` +
            `or keep ${settings.provider} for answers and set EMBED_PROVIDER=gemini or EMBED_PROVIDER=ollama.`,
          503,
        );
      }
      throw new AppError(
        "OPENAI_API_KEY is not set. Create a key at https://platform.openai.com/api-keys (OpenAI needs prepaid credits) " +
          "and put it in .env, or set LLM_PROVIDER to claude, ollama or gemini in .env.",
        503,
      );
    }
  }

  async function post(path: string, body: unknown): Promise<Record<string, unknown>> {
    assertReady();
    let response: Response;
    try {
      response = await fetch(`${settings.openaiBaseUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new AppError(
        "Cannot reach OpenAI. Check your internet connection; a call also stops after 3 minutes (or set LLM_PROVIDER=ollama to work offline).",
        503,
      );
    }
    const payload = (await response.json().catch(() => ({}))) as {
      error?: { message?: unknown; code?: unknown };
    } & Record<string, unknown>;
    if (!response.ok) {
      const detail =
        typeof payload.error?.message === "string"
          ? payload.error.message
          : `HTTP ${response.status}`;
      if (response.status === 401 || response.status === 403) {
        throw new AppError(
          "OpenAI did not accept the API key. Check OPENAI_API_KEY in .env (keys come from https://platform.openai.com/api-keys).",
          503,
        );
      }
      if (response.status === 429) {
        // OpenAI uses 429 both for "too fast" and for "no credits left".
        throw new AppError(
          payload.error?.code === "insufficient_quota"
            ? "Your OpenAI account has no credits left. Add prepaid credits at https://platform.openai.com/settings/organization/billing."
            : "OpenAI says too many requests were sent. Wait a minute and try again.",
          503,
        );
      }
      throw new AppError(`OpenAI returned an error: ${detail}`, 502);
    }
    return payload;
  }

  return {
    name: "openai",
    chatModel,
    embedModel,
    assertReady,

    async embed(_kind, texts) {
      const vectors: number[][] = [];
      for (let start = 0; start < texts.length; start += BATCH_SIZE) {
        const batch = texts.slice(start, start + BATCH_SIZE);
        const payload = await post("/embeddings", {
          model: embedModel,
          input: batch,
          dimensions: EMBED_DIMENSIONS,
        });
        const data = payload.data as { embedding?: unknown; index?: number }[] | undefined;
        if (!Array.isArray(data) || data.length !== batch.length) {
          throw new AppError("OpenAI returned an unexpected embedding response.", 502);
        }
        // Results carry an index; sort so the order always matches the input.
        for (const item of [...data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0))) {
          if (!Array.isArray(item.embedding)) {
            throw new AppError("OpenAI returned an unexpected embedding response.", 502);
          }
          vectors.push(item.embedding as number[]);
        }
      }
      return vectors;
    },

    async generate(prompt) {
      // No temperature: OpenAI's newest models reason before answering and may refuse that setting.
      const payload = (await post("/chat/completions", {
        model: chatModel,
        messages: [{ role: "user", content: prompt }],
      })) as OpenAiAnswer;
      const choice = payload.choices?.[0];
      const text = typeof choice?.message?.content === "string" ? choice.message.content : "";
      if (!text) {
        throw new AppError(
          `OpenAI did not return an answer (reason: ${choice?.finish_reason ?? "unknown"}). Try rephrasing the question.`,
          502,
        );
      }
      return {
        text,
        attributes: definedAttributes({
          "gen_ai.usage.input_tokens": num(payload.usage?.prompt_tokens),
          "gen_ai.usage.output_tokens": num(payload.usage?.completion_tokens),
          "gen_ai.response.finish_reasons": choice?.finish_reason
            ? [choice.finish_reason]
            : undefined,
        }),
      };
    },
  };
}
