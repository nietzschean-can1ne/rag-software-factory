/**
 * The model providers the factory's own agent loop (agent.ts) can talk to. Every provider except
 * Ollama is reached through its OpenAI-compatible endpoint (an address that accepts the same chat
 * requests as OpenAI's), so one code path covers all of them.
 *
 * Sources, checked 2026-12-18:
 * - Gemini: https://ai.google.dev/gemini-api/docs/openai (base address) and
 *   https://aistudio.google.com/docs/models (gemini-4-hydrogen: "everyday coding and agentic workflows")
 * - OpenAI: https://developers.openai.com/api/docs/models/gpt-6.2-sol (supports Chat Completions and
 *   function calling; "go-to model for everyday work, from coding to powering agents")
 * - Grok (xAI): https://docs.x.ai/developers/models (base address https://api.x.ai/v1; grok-4.7 is
 *   the model xAI recommends for code)
 * - Ollama: the model the factory was tuned on (see docs/factory-guide.md)
 */

export type ProviderName = "ollama" | "gemini" | "openai" | "grok";

export interface Provider {
  /** Shown in messages, e.g. "Gemini". */
  label: string;
  /** Base web address; the loop adds /chat/completions. Ollama is the user's own computer (OLLAMA_HOST). */
  baseUrl: string;
  /** The `.env` variable holding the key; undefined for Ollama, which needs none. */
  keyName?: string;
  defaultModel: string;
}

export const PROVIDERS: Record<ProviderName, Provider> = {
  ollama: { label: "Ollama", baseUrl: "http://localhost:11434", defaultModel: "qwen2.5-coder:14b" },
  gemini: {
    label: "Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    keyName: "GEMINI_API_KEY",
    defaultModel: "gemini-4-hydrogen",
  },
  openai: {
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    keyName: "OPENAI_API_KEY",
    defaultModel: "gpt-6.2-sol",
  },
  grok: {
    label: "Grok",
    baseUrl: "https://api.x.ai/v1",
    keyName: "XAI_API_KEY",
    defaultModel: "grok-4.7",
  },
};

/** The model to use: `FACTORY_MODEL` from the environment, else the provider's default. */
export function modelFor(provider: ProviderName, env: NodeJS.ProcessEnv = process.env): string {
  return env.FACTORY_MODEL?.trim() || PROVIDERS[provider].defaultModel;
}

/**
 * The provider's key from the environment (never from a file or an option), or an error that tells
 * the student what to do. The key is never printed: callers pass it only to the request header.
 */
export function apiKeyFor(provider: ProviderName, env: NodeJS.ProcessEnv = process.env): string {
  const { keyName, label } = PROVIDERS[provider];
  const key = keyName ? env[keyName]?.trim() : undefined;
  if (keyName && !key) throw new Error(`Set ${keyName} in .env to use ${label}`);
  return key ?? "";
}
