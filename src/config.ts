import { resolve } from "node:path";

export const OLLAMA_EMBED_MODEL = "nomic-embed-text";
export const OLLAMA_CHAT_MODEL = "llama3.2";
// Model names from https://ai.google.dev/gemini-api/docs/models and .../embeddings (checked 2026-12-14).
export const GEMINI_EMBED_MODEL = "gemini-embedding-001";
export const GEMINI_CHAT_MODEL = "gemini-3.5-flash-lite";
/** Gemini embeddings default to 3072 numbers; 768 keeps the database small and matches the Ollama model. */
export const GEMINI_EMBED_DIMENSIONS = 768;
export const CHUNK_SIZE = 500;
export const CHUNK_OVERLAP = 100;
export const TOP_K = 3;
export const MAX_QUESTION_LENGTH = 500;
export const DEFAULT_PORT = 2253;
export const HOST = "127.0.0.1";

export type ModelProvider = "gemini" | "ollama";

export interface Settings {
  provider: ModelProvider;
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
  const provider = env.MODEL_PROVIDER ?? "gemini";
  if (provider !== "gemini" && provider !== "ollama") {
    throw new Error(`MODEL_PROVIDER must be "gemini" or "ollama", got "${provider}".`);
  }
  const rawPort = env.PORT ?? String(DEFAULT_PORT);
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`PORT must be a whole number from 1 to 65535, got "${rawPort}".`);
  }
  return {
    provider,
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

/** Which embedding model the current provider uses (the vector store records this). */
export function embedModelName(settings: Settings): string {
  return settings.provider === "gemini" ? GEMINI_EMBED_MODEL : OLLAMA_EMBED_MODEL;
}
