import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { trace } from "@opentelemetry/api";

export type EventData = Record<string, string | number | boolean>;

export interface EventLog {
  file: string;
  /** Appends one line to events.jsonl and, when a span is active, records the same event on it. */
  emit: (type: string, data?: EventData) => void;
}

/** Never put keys, headers or environment variables in `data`: it goes to disk and to spans. */
export function createEventLog(file: string): EventLog {
  mkdirSync(dirname(file), { recursive: true });
  return {
    file,
    emit(type, data = {}) {
      appendFileSync(
        file,
        `${JSON.stringify({ time: new Date().toISOString(), type, ...data })}\n`,
      );
      trace.getActiveSpan()?.addEvent(type, data);
    },
  };
}
