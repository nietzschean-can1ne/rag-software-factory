import { type Attributes, context, type Span, SpanStatusCode, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { resourceFromAttributes } from "@opentelemetry/resources";
import {
  ConsoleSpanExporter,
  SimpleSpanProcessor,
  type SpanExporter,
  TracerProvider,
} from "@opentelemetry/sdk-trace";

const TRACER_NAME = "moonbeam-bakery-assistant";
const MAX_CONTENT_CHARS = 4000;

let recordContent = false;

export interface TelemetryOptions {
  serviceName: string;
  /** "none" records nothing; "console" prints each finished span; or pass any exporter (tests do). */
  exporter: "none" | "console" | SpanExporter;
  /** When true, question, prompt and answer text are attached to spans (capped at 4000 characters). */
  traceContent: boolean;
}

/**
 * Turns tracing on. With exporter "none" nothing is installed, so every span call
 * below is a free no-op. Returns a function that flushes and switches tracing off.
 */
export function initTelemetry(options: TelemetryOptions): () => Promise<void> {
  recordContent = options.traceContent;
  if (options.exporter === "none") return async () => {};
  const exporter = options.exporter === "console" ? new ConsoleSpanExporter() : options.exporter;
  const provider = new TracerProvider({
    resource: resourceFromAttributes({ "service.name": options.serviceName }),
    spanProcessors: [new SimpleSpanProcessor({ exporter })],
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
