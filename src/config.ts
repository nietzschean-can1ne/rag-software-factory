import { resolve } from "node:path";

export const EMBED_MODEL = "nomic-embed-text";
export const CHAT_MODEL = "llama3.2";
export const CHUNK_SIZE = 500;
export const CHUNK_OVERLAP = 100;
export const TOP_K = 3;
export const MAX_QUESTION_LENGTH = 500;
export const DEFAULT_PORT = 2253;
export const HOST = "127.0.0.1";

export interface Settings {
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
  const rawPort = env.PORT ?? String(DEFAULT_PORT);
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`PORT must be a whole number from 1 to 65535, got "${rawPort}".`);
  }
  return {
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
