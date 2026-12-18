import type { Settings } from "../config.ts";
import { AppError } from "../errors.ts";
import { definedAttributes, type LlmProvider, num, REQUEST_TIMEOUT_MS } from "./types.ts";

// xAI's OpenAI-compatible chat endpoint (POST /v1/chat/completions) and its flagship model, from
// https://docs.grok.com/developers/rest-api-reference/inference/chat-completions and
// https://docs.grok.com/developers/models (checked 2026-12-18).
const CHAT_MODEL = "grok-4.7";

interface GrokAnswer {
  choices?: { message?: { content?: unknown }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

/** Grok from xAI. Answers only: Grok is not used for search, so `EMBED_PROVIDER` names another provider. Reads `XAI_API_KEY`, `XAI_BASE_URL` (tests only) and `LLM_MODEL`. */
export function createGrok(settings: Settings): LlmProvider {
  const apiKey = settings.xaiApiKey;
  const chatModel = settings.model ?? CHAT_MODEL;

  function assertReady(): void {
    if (!apiKey) {
      throw new AppError(
        "XAI_API_KEY is not set. Create a key at https://console.x.ai (xAI needs paid credits) " +
          "and put it in .env, or set LLM_PROVIDER to claude, ollama or gemini in .env.",
        503,
      );
    }
  }

  return {
    name: "grok",
    chatModel,
    assertReady,

    async generate(prompt) {
      assertReady();
      let response: Response;
      try {
        response = await fetch(`${settings.xaiBaseUrl}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({ model: chatModel, messages: [{ role: "user", content: prompt }] }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch {
        throw new AppError(
          "Cannot reach xAI. Check your internet connection; a call also stops after 3 minutes (or set LLM_PROVIDER=ollama to work offline).",
          503,
        );
      }
      const payload = (await response.json().catch(() => ({}))) as {
        error?: string | { message?: unknown };
      } & GrokAnswer;
      if (!response.ok) {
        const rawError = payload.error;
        const detail =
          typeof rawError === "string"
            ? rawError
            : typeof rawError?.message === "string"
              ? rawError.message
              : `HTTP ${response.status}`;
        if (response.status === 401 || response.status === 403) {
          throw new AppError(
            "xAI did not accept the API key. Check XAI_API_KEY in .env (keys come from https://console.x.ai).",
            503,
          );
        }
        if (response.status === 429) {
          throw new AppError(
            "xAI says too many requests were sent, or the account has no credits left. Wait a minute, or add credits at https://console.x.ai.",
            503,
          );
        }
        throw new AppError(`xAI returned an error: ${detail}`, 502);
      }
      const choice = payload.choices?.[0];
      const text = typeof choice?.message?.content === "string" ? choice.message.content : "";
      if (!text) {
        throw new AppError(
          `xAI did not return an answer (reason: ${choice?.finish_reason ?? "unknown"}). Try rephrasing the question.`,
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
