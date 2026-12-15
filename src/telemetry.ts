import { type Attributes, context, type Span, SpanStatusCode, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import {
  BatchSpanProcessor,
  ConsoleSpanExporter,
  SimpleSpanProcessor,
  type SpanExporter,
  type SpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";

import type { Settings } from "./config.ts";

const TRACER_NAME = "moonbeam-bakery-assistant";
const MAX_CONTENT_CHARS = 4000;

let recordContent = false;

/** Where to send traces on Langfuse (an observability service); see `loadSettings`. */
export interface LangfuseOptions {
  publicKey: string;
  secretKey: string;
  /** The Langfuse host, for example https://us.cloud.langfuse.com (United States region). */
  baseUrl: string;
}

export interface TelemetryOptions {
  serviceName: string;
  /** "none" records nothing; "console" prints each finished span; or pass any exporter (tests do). */
  exporter: "none" | "console" | SpanExporter;
  /** When true, question, prompt and answer text are attached to spans (capped at 4000 characters). */
  traceContent: boolean;
  /** When set, every finished span is also sent to Langfuse (in batches, flushed on shutdown). */
  langfuse?: LangfuseOptions | undefined;
}

/** Langfuse's OpenTelemetry endpoint; the same address and Basic login the Langfuse SDK uses. */
function langfuseProcessor({ publicKey, secretKey, baseUrl }: LangfuseOptions): SpanProcessor {
  const login = Buffer.from(`${publicKey}:${secretKey}`).toString("base64");
  const exporter = new OTLPTraceExporter({
    url: `${baseUrl}/api/public/otel/v1/traces`,
    headers: { Authorization: `Basic ${login}`, "x-langfuse-ingestion-version": "4" },
  });
  return new BatchSpanProcessor({ exporter });
}

/** Starts tracing the way the settings ask (terminal output and/or Langfuse). */
export function startTelemetry(settings: Settings): () => Promise<void> {
  return initTelemetry({
    serviceName: settings.serviceName,
    exporter: settings.traceExporter,
    traceContent: settings.traceContent,
    langfuse: settings.langfuse,
  });
}

/**
 * Turns tracing on. With exporter "none" and no Langfuse nothing is installed, so every
 * span call below is a free no-op. Returns a function that flushes and switches tracing off.
 */
export function initTelemetry(options: TelemetryOptions): () => Promise<void> {
  recordContent = options.traceContent;
  const spanProcessors: SpanProcessor[] = [];
  if (options.exporter !== "none") {
    const exporter = options.exporter === "console" ? new ConsoleSpanExporter() : options.exporter;
    spanProcessors.push(new SimpleSpanProcessor({ exporter }));
  }
  if (options.langfuse) spanProcessors.push(langfuseProcessor(options.langfuse));
  if (spanProcessors.length === 0) return async () => {};
  const provider = new TracerProvider({
    resource: resourceFromAttributes({ "service.name": options.serviceName }),
    spanProcessors,
  });
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  trace.setGlobalTracerProvider(provider);
  return async () => {
    await provider.shutdown();
    trace.disable();
    context.disable();
    recordContent = false;
  };
}

/** Runs `fn` inside a new span (child of the current one). Failures mark the span as an error. */
export async function withSpan<T>(
  name: string,
  attributes: Attributes,
  fn: (span: Span) => Promise<T>,
): Promise<T> {
  return trace.getTracer(TRACER_NAME).startActiveSpan(name, { attributes }, async (span) => {
    try {
      return await fn(span);
    } catch (error) {
      span.recordException(error instanceof Error ? error : String(error));
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: error instanceof Error ? error.message : String(error),
      });
      throw error;
    } finally {
      span.end();
    }
  });
}

/** Attaches free text (question, prompt, answer) to a span only when TRACE_CONTENT=true. */
export function setContent(span: Span, key: string, value: string): void {
  if (recordContent) span.setAttribute(key, value.slice(0, MAX_CONTENT_CHARS));
}
