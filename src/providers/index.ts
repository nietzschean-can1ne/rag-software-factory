import type { Settings } from "../config.ts";
import { createGemini } from "./gemini.ts";
import { createOllama } from "./ollama.ts";
import type { LlmProvider } from "./types.ts";

/**
 * The one place where LLM (large language model) providers are chosen.
 * To add a provider: write `src/providers/<name>.ts`, then add one line here.
 */
export const PROVIDERS = {
  gemini: (s: Settings) => createGemini(s.geminiApiKey, s.geminiBaseUrl),
  ollama: (s: Settings) => createOllama(s.ollamaHost),
} satisfies Record<string, (settings: Settings) => LlmProvider>;

export type ProviderName = keyof typeof PROVIDERS;

export const PROVIDER_NAMES = Object.keys(PROVIDERS) as ProviderName[];
