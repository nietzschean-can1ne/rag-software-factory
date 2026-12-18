import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SpanStatusCode } from "@opentelemetry/api";
import { InMemorySpanExporter, type ReadableSpan } from "@opentelemetry/sdk-trace";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { answerQuestion } from "../src/answer.ts";
import { loadSettings, type Settings } from "../src/config.ts";
import { ingest } from "../src/ingest.ts";
import { createAppServer, listen } from "../src/server.ts";
import { initTelemetry, withSpan } from "../src/telemetry.ts";
import { type FakeOllama, startFakeOllama } from "./helpers/fakeOllama.ts";

let fake: FakeOllama;
let tmp: string;
let settings: Settings;

beforeAll(async () => {
  fake = await startFakeOllama();
  tmp = await mkdtemp(join(tmpdir(), "bakery-otel-"));
  settings = loadSettings({
    LLM_PROVIDER: "ollama",
    OLLAMA_HOST: fake.url,
    DB_PATH: join(tmp, "db"),
  });
  await ingest(settings);
});

afterAll(async () => {
  await fake.close();
  await rm(tmp, { recursive: true, force: true });
});

beforeEach(() => {
  fake.failWith.clear();
  fake.requests.length = 0;
});

/** Runs `fn` with tracing on and returns the spans it produced. */
async function traced(traceContent: boolean, fn: () => Promise<unknown>): Promise<ReadableSpan[]> {
  const exporter = new InMemorySpanExporter();
  const shutdown = initTelemetry({ serviceName: "test", exporter, traceContent });
  try {
    await fn().catch(() => {});
    return exporter.getFinishedSpans();
  } finally {
    await shutdown();
  }
}

const byName = (spans: ReadableSpan[], prefix: string) =>
  spans.find((s) => s.name.startsWith(prefix)) as ReadableSpan;

describe("ask traces", () => {
  it("records the span tree, one trace, and GenAI attributes", async () => {
    const spans = await traced(false, () =>
      withSpan("ask", {}, () => answerQuestion(settings, "How much is a Comet Croissant?")),
    );
    expect(spans.map((s) => s.name).sort()).toEqual(
      [
        "ask",
        "embeddings nomic-embed-text",
        "retrieval",
        "prompt.build",
        "text_completion llama3.2",
      ].sort(),
    );
    expect(new Set(spans.map((s) => s.spanContext().traceId)).size).toBe(1);
    const root = byName(spans, "ask");
    for (const child of spans.filter((s) => s !== root)) {
      expect(child.parentSpanContext?.spanId).toBe(root.spanContext().spanId);
    }

    const completion = byName(spans, "text_completion").attributes;
    expect(completion).toMatchObject({
      "gen_ai.operation.name": "text_completion",
      "gen_ai.provider.name": "ollama",
      "gen_ai.request.model": "llama3.2",
      "gen_ai.request.temperature": 0,
      "gen_ai.usage.input_tokens": 11,
      "gen_ai.usage.output_tokens": 5,
      "gen_ai.response.finish_reasons": ["stop"],
      "rag.ollama.load_ms": 3,
    });
    expect(byName(spans, "embeddings").attributes["gen_ai.operation.name"]).toBe("embeddings");

    const retrieval = byName(spans, "retrieval").attributes;
    const results = JSON.parse(String(retrieval["rag.retrieval.results"])) as { id: string }[];
    expect(results).toHaveLength(3);
    expect(retrieval["rag.retrieval.top_k"]).toBe(3);
    expect(typeof retrieval["rag.retrieval.top_score"]).toBe("number");
    expect(root.attributes["rag.sources.count"]).toBe(3);
    expect(root.attributes["rag.answer.refused"]).toBe(false);
  });

  it("names the service from the settings", async () => {
    const spans = await traced(false, () => withSpan("ask", {}, async () => {}));
    expect(spans[0]?.resource.attributes["service.name"]).toBe("test");
  });

  it("matches the retrieval span to the sources returned to the customer", async () => {
    let returned: string[] = [];
    const spans = await traced(false, () =>
      withSpan("ask", {}, async () => {
        returned = (await answerQuestion(settings, "wifi password")).sources.map((s) => s.id);
      }),
    );
    const results = JSON.parse(
      String(byName(spans, "retrieval").attributes["rag.retrieval.results"]),
    );
    expect(results.map((r: { id: string }) => r.id)).toEqual(returned);
  });

  it("marks refusals", async () => {
    fake.reply = () => "I don't know based on the provided documents.";
    const spans = await traced(false, () =>
      withSpan("ask", {}, () => answerQuestion(settings, "football?")),
    );
    fake.reply = () => "FAKE ANSWER [1]";
    expect(byName(spans, "ask").attributes).toMatchObject({
      "rag.answer.refused": true,
      "rag.sources.count": 0,
    });
  });

  it("keeps question, prompt and answer text off spans unless TRACE_CONTENT is on", async () => {
    const run = () => withSpan("ask", {}, () => answerQuestion(settings, "secret question"));
    const off = await traced(false, run);
    expect(JSON.stringify(off.map((s) => s.attributes))).not.toContain("secret question");

    const on = await traced(true, run);
    expect(byName(on, "ask").attributes["langfuse.observation.input"]).toBe("secret question");
    const output = JSON.parse(String(byName(on, "ask").attributes["langfuse.observation.output"]));
    expect(output.answer).toBe("FAKE ANSWER [1]");
    expect(output.sources).toHaveLength(3);
    expect(
      String(byName(on, "text_completion").attributes["langfuse.observation.input"]),
    ).toContain("QUESTION: secret question");
  });

  it("never records vectors or chunk text, even with content on", async () => {
    const on = await traced(true, () =>
      withSpan("ask", {}, () => answerQuestion(settings, "How much is a Comet Croissant?")),
    );
    const retrieval = JSON.stringify(byName(on, "retrieval").attributes);
    expect(retrieval).not.toContain("cardamom");
    for (const span of on) expect(JSON.stringify(span.attributes)).not.toMatch(/\d\.\d{8,}/);
  });

  it("marks the failing span and the root as errors when Ollama fails", async () => {
    fake.failWith.set("/api/generate", 404);
    const spans = await traced(false, () =>
      withSpan("ask", {}, () => answerQuestion(settings, "hello")),
    );
    expect(byName(spans, "text_completion").status.code).toBe(SpanStatusCode.ERROR);
    expect(byName(spans, "ask").status.code).toBe(SpanStatusCode.ERROR);
  });

  it("records nothing when the exporter is none", async () => {
    const shutdown = initTelemetry({ serviceName: "test", exporter: "none", traceContent: true });
    const result = await withSpan("ask", {}, async (span) => {
      const answer = await answerQuestion(settings, "hello");
      return { answer, recording: span.isRecording() };
    });
    await shutdown();
    expect(result.recording).toBe(false);
    expect(result.answer.answer).toBe("FAKE ANSWER [1]");
  });

  it("records http.response.status_code on GET /api/passage for 400, 404 and 200", async () => {
    const server = createAppServer(settings);
    const port = await listen(server, 0);
    const baseUrl = `http://127.0.0.1:${port}`;
    try {
      const spans = await traced(false, async () => {
        expect((await fetch(`${baseUrl}/api/passage`)).status).toBe(400);
        expect((await fetch(`${baseUrl}/api/passage?id=nope.md%230`)).status).toBe(404);
        expect((await fetch(`${baseUrl}/api/passage?id=opening-hours.md%230`)).status).toBe(200);
      });
      const passageSpans = spans.filter((s) => s.name === "GET /api/passage");
      expect(passageSpans.map((s) => s.attributes["http.response.status_code"])).toEqual([
        400, 404, 200,
      ]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("ingest traces", () => {
  it("has one embeddings span per file and a lancedb.write span", async () => {
    const spans = await traced(false, () => ingest({ ...settings, dbPath: join(tmp, "db2") }));
    const root = byName(spans, "ingest");
    expect(spans.filter((s) => s.name.startsWith("embeddings"))).toHaveLength(5);
    expect(byName(spans, "lancedb.write").attributes["rag.chunks"]).toBe(
      root.attributes["rag.chunks"],
    );
    expect(root.attributes["rag.files"]).toBe(5);
  });
});
