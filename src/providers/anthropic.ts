import type { Settings } from "../config.ts";
import { AppError } from "../errors.ts";
import { definedAttributes, type LlmProvider, num, REQUEST_TIMEOUT_MS } from "./types.ts";

// Model and request shape from https://platform.claude.com/docs/en/api/messages (checked 2026-12-15).
const CHAT_MODEL = "claude-haiku-5-5";
const API_VERSION = "2023-06-01";
/** The Messages API requires a limit. Claude may think before answering, and thinking counts toward it. */
const MAX_TOKENS = 4096;

interface AnthropicAnswer {
  content?: { type?: string; text?: string }[];
  stop_reason?: string;
  usage?: { input_tokens?: number; output_tokens?: number };
}

/**
 * Anthropic (Claude). Answers only: Claude has no embedding model, so `EMBED_PROVIDER` names another
 * provider for search. Reads `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL` (tests only) and `LLM_MODEL`.
 */
export function createAnthropic(settings: Settings): LlmProvider {
  const apiKey = settings.anthropicApiKey;
  const chatModel = settings.model ?? CHAT_MODEL;

  function assertReady(): void {
    if (!apiKey) {
      throw new AppError(
        "ANTHROPIC_API_KEY is not set. Create a key at https://platform.claude.com/settings/keys (Claude needs prepaid credits) " +
          "and put it in .env, or set LLM_PROVIDER to claude, ollama or gemini in .env.",
        503,
      );
    }
  }

  return {
    name: "anthropic",
    chatModel,
    assertReady,

    async generate(prompt) {
      assertReady();
      let response: Response;
      try {
        response = await fetch(`${settings.anthropicBaseUrl}/messages`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-api-key": apiKey as string,
            "anthropic-version": API_VERSION,
          },
          // No temperature: current Claude models reject it.
          body: JSON.stringify({
            model: chatModel,
            max_tokens: MAX_TOKENS,
            messages: [{ role: "user", content: prompt }],
          }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch {
        throw new AppError(
          "Cannot reach Anthropic. Check your internet connection; a call also stops after 3 minutes (or set LLM_PROVIDER=ollama to work offline).",
          503,
        );
      }
      const payload = (await response.json().catch(() => ({}))) as {
        error?: { message?: unknown };
      } & AnthropicAnswer;
      if (!response.ok) {
        const detail =
          typeof payload.error?.message === "string"
            ? payload.error.message
            : `HTTP ${response.status}`;
        if (response.status === 401 || response.status === 403) {
          throw new AppError(
            "Anthropic did not accept the API key. Check ANTHROPIC_API_KEY in .env (keys come from https://platform.claude.com/settings/keys).",
            503,
          );
        }
        if (response.status === 429) {
          throw new AppError(
            "Anthropic says too many requests were sent. Wait a minute and try again.",
            503,
          );
        }
        if (response.status === 400 && /credit balance/i.test(detail)) {
          throw new AppError(
            "Your Anthropic account has no credits left. Add prepaid credits at https://platform.claude.com/settings/billing.",
            503,
          );
        }
        throw new AppError(`Anthropic returned an error: ${detail}`, 502);
      }
      // The reply is a list of blocks; thinking blocks are not part of the answer.
      const text = (payload.content ?? [])
        .filter((block) => block.type === "text")
        .map((block) => block.text ?? "")
        .join("");
      if (!text) {
        throw new AppError(
          `Anthropic did not return an answer (reason: ${payload.stop_reason ?? "unknown"}). Try rephrasing the question.`,
          502,
        );
      }
      return {
        text,
        attributes: definedAttributes({
          "gen_ai.usage.input_tokens": num(payload.usage?.input_tokens),
          "gen_ai.usage.output_tokens": num(payload.usage?.output_tokens),
          "gen_ai.response.finish_reasons": payload.stop_reason ? [payload.stop_reason] : undefined,
        }),
      };
    },
  };
}
