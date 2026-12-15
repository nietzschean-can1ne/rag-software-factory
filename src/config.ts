import { resolve } from "node:path";

import { PROVIDER_NAMES, type ProviderName } from "./providers/index.ts";

export const CHUNK_SIZE = 500;
export const CHUNK_OVERLAP = 100;
export const TOP_K = 3;
export const MAX_QUESTION_LENGTH = 500;
export const DEFAULT_PORT = 2253;
export const HOST = "127.0.0.1";

export interface Settings {
  /** Which LLM (large language model) provider to use: the `LLM_PROVIDER` setting. */
  provider: ProviderName;
  geminiApiKey: string | undefined;
  geminiBaseUrl: string;
  ollamaHost: string;
  docsDir: string;
  dbPath: string;
  port: number;
  openBrowser: boolean;
  traceExporter: "none" | "console";
  traceContent: boolean;
  serviceName: string;
}

/** Reads settings from environment variables (see .env.example). Nothing else is configurable. */
export function loadSettings(env: NodeJS.ProcessEnv = process.env): Settings {
  const exporter = env.OTEL_TRACES_EXPORTER ?? "none";
  if (exporter !== "none" && exporter !== "console") {
    throw new Error(`OTEL_TRACES_EXPORTER must be "none" or "console", got "${exporter}".`);
  }
  if (env.MODEL_PROVIDER !== undefined && env.LLM_PROVIDER === undefined) {
    throw new Error(
      "MODEL_PROVIDER was renamed to LLM_PROVIDER. Rename it in your .env file or environment (the values stay the same).",
    );
  }
  const provider = env.LLM_PROVIDER ?? "gemini";
  if (!(PROVIDER_NAMES as string[]).includes(provider)) {
    const choices = PROVIDER_NAMES.map((name) => `"${name}"`).join(" or ");
    throw new Error(`LLM_PROVIDER must be ${choices}, got "${provider}".`);
  }
  const rawPort = env.PORT ?? String(DEFAULT_PORT);
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`PORT must be a whole number from 1 to 65535, got "${rawPort}".`);
  }
  return {
    provider: provider as ProviderName,
    geminiApiKey: env.GEMINI_API_KEY?.trim() || undefined,
    geminiBaseUrl: (
      env.GEMINI_BASE_URL ?? "https://generativelanguage.googleapis.com/v1beta"
    ).replace(/\/+$/, ""),
    ollamaHost: (env.OLLAMA_HOST ?? "http://localhost:11434").replace(/\/+$/, ""),
    docsDir: resolve(env.DOCS_DIR ?? "bakery-docs"),
    dbPath: resolve(env.DB_PATH ?? "data/lancedb"),
    port,
    openBrowser: !env.CI && !env.NO_OPEN,
    traceExporter: exporter,
    traceContent: env.TRACE_CONTENT === "true",
    serviceName: env.OTEL_SERVICE_NAME ?? "moonbeam-bakery-assistant",
  };
}
