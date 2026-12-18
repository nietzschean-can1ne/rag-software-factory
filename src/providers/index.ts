import type { Settings } from "../config.ts";
import { createAnthropic } from "./anthropic.ts";
import { createClaude } from "./claude.ts";
import { createGemini } from "./gemini.ts";
import { createGrok } from "./grok.ts";
import { createOllama } from "./ollama.ts";
import { createOpenAi } from "./openai.ts";
import type { LlmProvider } from "./types.ts";

/**
 * The one place where LLM (large language model) providers are chosen.
 * To add a provider: write `src/providers/<name>.ts`, then add one line here.
 */
export const PROVIDERS = {
  gemini: createGemini,
  openai: createOpenAi,
  anthropic: createAnthropic,
  claude: createClaude,
  grok: createGrok,
  ollama: createOllama,
} satisfies Record<string, (settings: Settings) => LlmProvider>;

export type ProviderName = keyof typeof PROVIDERS;

export const PROVIDER_NAMES = Object.keys(PROVIDERS) as ProviderName[];

/** The providers that can also turn text into vectors (Claude and Grok cannot). Keep in step with the files above. */
export const EMBED_PROVIDER_NAMES: ProviderName[] = ["gemini", "openai", "ollama"];
