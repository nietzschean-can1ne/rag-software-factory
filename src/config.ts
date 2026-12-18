import { dirname, join, resolve } from "node:path";
import { EMBED_PROVIDER_NAMES, PROVIDER_NAMES, type ProviderName } from "./providers/index.ts";
import type { LangfuseOptions, OtlpOptions } from "./telemetry.ts";

export const CHUNK_SIZE = 500;
export const CHUNK_OVERLAP = 100;
export const TOP_K = 3;
export const MAX_QUESTION_LENGTH = 500;
export const DEFAULT_PORT = 2253;
export const HOST = "127.0.0.1";
/** What answers when `LLM_PROVIDER` is empty (it runs Claude Code on the user's own Claude subscription). */
export const DEFAULT_PROVIDER: ProviderName = "claude";

export interface Settings {
  /** Which LLM (large language model) provider to use: the `LLM_PROVIDER` setting. */
  provider: ProviderName;
  /** Which provider turns text into vectors for search: `EMBED_PROVIDER`, normally the same as `provider`. */
  embedProvider: ProviderName;
  /** `LLM_MODEL`: overrides the answer model of the provider. */
  model: string | undefined;
  /** `LLM_EMBED_MODEL`: overrides the embedding model of the embed provider. */
  embedModel: string | undefined;
  geminiApiKey: string | undefined;
  openaiApiKey: string | undefined;
  anthropicApiKey: string | undefined;
  xaiApiKey: string | undefined;
  geminiBaseUrl: string;
  openaiBaseUrl: string;
  anthropicBaseUrl: string;
  xaiBaseUrl: string;
  ollamaHost: string;
  docsDir: string;
  dbPath: string;
  /** Where each model call is logged: `usage.jsonl` beside the database (so `data/usage.jsonl` by default). */
  usageLogPath: string;
  port: number;
  openBrowser: boolean;
  traceExporter: "none" | "console";
  traceContent: boolean;
  serviceName: string;
  /** Langfuse tracing, on only when both `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` are set. */
  langfuse: LangfuseOptions | undefined;
  /** Any OTLP endpoint (Grafana Cloud), on only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set. */
  otlp: OtlpOptions | undefined;
}

/** Providers that answer but cannot make vectors use this one for search unless `EMBED_PROVIDER` says otherwise (it was the default before Claude and Grok were added). */
const DEFAULT_EMBED_PROVIDER: Partial<Record<ProviderName, ProviderName>> = {
  claude: "gemini",
  grok: "gemini",
};

const quoted = (names: string[]) =>
  names
    .map((name) => `"${name}"`)
    .join(", ")
    .replace(/, ([^,]*)$/, " or $1");
const trimmed = (value: string | undefined) => value?.trim() || undefined;
const url = (value: string | undefined, fallback: string) =>
  (value ?? fallback).replace(/\/+$/, "");

const isLoopback = ({ hostname }: URL) => ["localhost", "127.0.0.1", "[::1]"].includes(hostname);

/** Parses `OTEL_EXPORTER_OTLP_HEADERS` ("Authorization=Basic xxx,other=value"). Never echoes a value. */
function otlpHeaders(raw: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const pair of raw?.split(",") ?? []) {
    if (!pair.trim()) continue;
    const at = pair.indexOf("=");
    const name = pair.slice(0, at).trim();
    if (at < 1 || !name) {
      throw new Error(
        'OTEL_EXPORTER_OTLP_HEADERS must look like "Name=value,Other=value" (the value is not shown here).',
      );
    }
    const value = pair.slice(at + 1).trim();
    try {
      headers[name] = decodeURIComponent(value);
    } catch {
      headers[name] = value;
    }
  }
  return headers;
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
  const provider = trimmed(env.LLM_PROVIDER) ?? DEFAULT_PROVIDER;
  if (!(PROVIDER_NAMES as string[]).includes(provider)) {
    throw new Error(`LLM_PROVIDER must be ${quoted(PROVIDER_NAMES)}, got "${provider}".`);
  }
  const embedProvider =
    trimmed(env.EMBED_PROVIDER) ?? DEFAULT_EMBED_PROVIDER[provider as ProviderName] ?? provider;
  if (!(EMBED_PROVIDER_NAMES as string[]).includes(embedProvider)) {
    throw new Error(
      ["anthropic", "claude", "grok"].includes(embedProvider)
        ? `${embedProvider === "grok" ? "Grok" : "Claude"} has no embedding model, so another provider must turn documents into numbers for search. Add EMBED_PROVIDER=gemini, EMBED_PROVIDER=openai or EMBED_PROVIDER=ollama to your .env file.`
        : `EMBED_PROVIDER must be ${quoted(EMBED_PROVIDER_NAMES)}, got "${embedProvider}".`,
    );
  }
  const publicKey = trimmed(env.LANGFUSE_PUBLIC_KEY);
  const secretKey = trimmed(env.LANGFUSE_SECRET_KEY);
  if (Boolean(publicKey) !== Boolean(secretKey)) {
    throw new Error(
      "Langfuse needs both LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY. Set both, or remove both to switch Langfuse off.",
    );
  }
  const rawEndpoint = trimmed(env.OTEL_EXPORTER_OTLP_ENDPOINT);
  if (rawEndpoint && !URL.canParse(rawEndpoint)) {
    throw new Error(
      `OTEL_EXPORTER_OTLP_ENDPOINT must be a full URL such as https://otlp-gateway-prod-us-east-0.grafana.net/otlp, got "${rawEndpoint}".`,
    );
  }
  // The headers carry a secret, so only this computer may be reached without https.
  if (
    rawEndpoint &&
    new URL(rawEndpoint).protocol !== "https:" &&
    !isLoopback(new URL(rawEndpoint))
  ) {
    throw new Error(
      "OTEL_EXPORTER_OTLP_ENDPOINT must start with https:// (http:// is allowed only for localhost).",
    );
  }
  const rawPort = env.PORT ?? String(DEFAULT_PORT);
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`PORT must be a whole number from 1 to 65535, got "${rawPort}".`);
  }
  const dbPath = resolve(env.DB_PATH ?? "data/lancedb");
  return {
    provider: provider as ProviderName,
    embedProvider: embedProvider as ProviderName,
    model: trimmed(env.LLM_MODEL),
    embedModel: trimmed(env.LLM_EMBED_MODEL),
    geminiApiKey: trimmed(env.GEMINI_API_KEY),
    openaiApiKey: trimmed(env.OPENAI_API_KEY),
    anthropicApiKey: trimmed(env.ANTHROPIC_API_KEY),
    xaiApiKey: trimmed(env.XAI_API_KEY),
    geminiBaseUrl: url(env.GEMINI_BASE_URL, "https://generativelanguage.googleapis.com/v1beta"),
    openaiBaseUrl: url(env.OPENAI_BASE_URL, "https://api.openai.com/v1"),
    anthropicBaseUrl: url(env.ANTHROPIC_BASE_URL, "https://api.anthropic.com/v1"),
    xaiBaseUrl: url(env.XAI_BASE_URL, "https://api.x.ai/v1"),
    ollamaHost: (env.OLLAMA_HOST ?? "http://localhost:11434").replace(/\/+$/, ""),
    docsDir: resolve(env.DOCS_DIR ?? "bakery-docs"),
    dbPath,
    usageLogPath: join(dirname(dbPath), "usage.jsonl"),
    port,
    openBrowser: !env.CI && !env.NO_OPEN,
    traceExporter: exporter,
    traceContent: env.TRACE_CONTENT === "true",
    serviceName: env.OTEL_SERVICE_NAME ?? "moonbeam-bakery-assistant",
    langfuse:
      publicKey && secretKey
        ? {
            publicKey,
            secretKey,
            baseUrl: url(trimmed(env.LANGFUSE_BASE_URL), "https://us.cloud.langfuse.com"),
          }
        : undefined,
    otlp: rawEndpoint
      ? {
          endpoint: url(rawEndpoint, rawEndpoint),
          headers: otlpHeaders(env.OTEL_EXPORTER_OTLP_HEADERS),
        }
      : undefined,
  };
}
