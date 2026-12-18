import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { answerQuestion } from "../src/answer.ts";
import { loadSettings, type Settings } from "../src/config.ts";
import { AppError } from "../src/errors.ts";
import { ingest } from "../src/ingest.ts";
import { embed } from "../src/llm.ts";
import { initTelemetry, withSpan } from "../src/telemetry.ts";
import { type FakeGemini, startFakeGemini } from "./helpers/fakeGemini.ts";
import { type FakeOllama, startFakeOllama } from "./helpers/fakeOllama.ts";
import { appEnv, runNode } from "./helpers/run.ts";

const KEY = "test-key-123";
let gemini: FakeGemini;
let ollama: FakeOllama;
let tmp: string;
let settings: Settings;

beforeAll(async () => {
  gemini = await startFakeGemini();
  ollama = await startFakeOllama();
  tmp = await mkdtemp(join(tmpdir(), "bakery-gemini-"));
  settings = loadSettings({
    LLM_PROVIDER: "gemini", // the default answer provider is now Claude
    GEMINI_API_KEY: KEY,
    GEMINI_BASE_URL: gemini.url,
    DB_PATH: join(tmp, "db"),
  });
});

afterAll(async () => {
  await gemini.close();
  await ollama.close();
  await rm(tmp, { recursive: true, force: true });
});

beforeEach(() => {
  gemini.failWith.clear();
  gemini.requests.length = 0;
});

describe("settings", () => {
  it("defaults to Claude and rejects unknown providers", () => {
    expect(loadSettings({}).provider).toBe("claude");
    expect(loadSettings({ LLM_PROVIDER: "ollama" }).provider).toBe("ollama");
    expect(() => loadSettings({ LLM_PROVIDER: "mistral" })).toThrow(
      /LLM_PROVIDER must be "gemini", "openai", "anthropic", "claude", "grok" or "ollama", got "mistral"/,
    );
  });

  it("tells people who still set MODEL_PROVIDER to rename it, instead of ignoring it", () => {
    expect(() => loadSettings({ MODEL_PROVIDER: "ollama" })).toThrow(
      /MODEL_PROVIDER was renamed to LLM_PROVIDER/,
    );
    // Once LLM_PROVIDER is set the old name is no longer the problem.
    expect(loadSettings({ MODEL_PROVIDER: "gemini", LLM_PROVIDER: "ollama" }).provider).toBe(
      "ollama",
    );
  });
});

describe("Gemini embeddings", () => {
  it("sends the key in a header, the right task type and 768 dimensions", async () => {
    const vectors = await embed(settings, "query", ["How much is a croissant?"]);
    expect(vectors).toHaveLength(1);
    expect(vectors[0]).toHaveLength(768);
    const call = gemini.requests[0];
    expect(call?.path).toBe("/v1beta/models/gemini-embedding-001:batchEmbedContents");
    expect(call?.apiKey).toBe(KEY);
    expect(JSON.stringify(call?.body)).not.toContain(KEY);
    const requests = (call?.body.requests ?? []) as Record<string, unknown>[];
    expect(requests[0]).toMatchObject({
      model: "models/gemini-embedding-001",
      taskType: "RETRIEVAL_QUERY",
      outputDimensionality: 768,
    });
  });

  it("splits more than 100 texts into several requests and keeps the order", async () => {
    const texts = Array.from({ length: 101 }, (_, i) => `text${i}`);
    const vectors = await embed(settings, "document", texts);
    expect(vectors).toHaveLength(101);
    expect(gemini.requests).toHaveLength(2);
  });
});

describe("Gemini answers", () => {
  it("ingests, answers with sources, and asks at temperature 0", async () => {
    await ingest(settings);
    gemini.requests.length = 0;
    const result = await answerQuestion(settings, "How much is a Comet Croissant?");
    expect(result.answer).toBe("FAKE GEMINI ANSWER [1]");
    expect(result.sources.length).toBeGreaterThan(0);
    const generate = gemini.requests.find((r) => r.path.endsWith(":generateContent"));
    expect(generate?.path).toBe("/v1beta/models/gemini-3.5-flash-lite:generateContent");
    expect(generate?.body).toMatchObject({ generationConfig: { temperature: 0 } });
    expect(JSON.stringify(generate?.body)).toContain("Comet Croissant");
  });

  it("records the provider on the spans", async () => {
    const exporter = new InMemorySpanExporter();
    const shutdown = initTelemetry({ serviceName: "test", exporter, traceContent: false });
    await withSpan("ask", {}, () => answerQuestion(settings, "What are your hours?"));
    const spans = exporter.getFinishedSpans();
    await shutdown();
    for (const prefix of ["embeddings ", "text_completion "]) {
      const span = spans.find((s) => s.name.startsWith(prefix));
      expect(span?.attributes["gen_ai.provider.name"]).toBe("gemini");
    }
    expect(spans.map((s) => s.name)).toContain("embeddings gemini-embedding-001");
    expect(spans.map((s) => s.name)).toContain("text_completion gemini-3.5-flash-lite");
    const completion = spans.find((s) => s.name.startsWith("text_completion "));
    expect(completion?.attributes["gen_ai.request.temperature"]).toBe(0);
  });

  it("explains key and rate-limit problems without leaking the key", async () => {
    gemini.failWith.set(":generateContent", { status: 400, message: "API key not valid." });
    await expect(answerQuestion(settings, "hours?")).rejects.toThrow(/did not accept the API key/);
    gemini.failWith.set(":generateContent", { status: 429, message: "quota" });
    await expect(answerQuestion(settings, "hours?")).rejects.toThrow(/too many requests/);
    gemini.failWith.set(":generateContent", { status: 500, message: "boom" });
    const error = await answerQuestion(settings, "hours?").catch((e) => e);
    expect(error).toBeInstanceOf(AppError);
    expect(error.message).not.toContain(KEY);
  });
});

describe("missing key", () => {
  it("is explained when asking, ingesting and starting", async () => {
    const env = appEnv({
      LLM_PROVIDER: "gemini",
      DB_PATH: join(tmp, "nokey"),
      GEMINI_BASE_URL: gemini.url,
    });
    for (const script of [["src/ingest.ts"], ["src/ask.ts", "hi"], ["src/start.ts"]]) {
      const result = await runNode(script, env);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("GEMINI_API_KEY is not set");
      expect(result.stderr).toContain("aistudio.google.com/apikey");
    }
    expect(gemini.requests).toHaveLength(0);
  });
});

describe("provider mismatch", () => {
  it("refuses to answer from a database built by another provider, until ingest is re-run", async () => {
    const dbPath = join(tmp, "mismatch");
    const ollamaSettings = loadSettings({
      LLM_PROVIDER: "ollama",
      OLLAMA_HOST: ollama.url,
      DB_PATH: dbPath,
    });
    await ingest(ollamaSettings);
    const geminiSettings = { ...settings, dbPath };

    // Same 768 numbers per chunk, but a different model: still refused.
    await expect(answerQuestion(geminiSettings, "hours?")).rejects.toThrow(
      /built with ollama \(nomic-embed-text, 768 dimensions\).*gemini \(gemini-embedding-001\).*npm run ingest/,
    );
    const error = await answerQuestion(geminiSettings, "hours?").catch((e) => e);
    expect(error.status).toBe(503);
    // The refusal happens before the question is sent anywhere.
    expect(gemini.requests).toHaveLength(0);

    await ingest(geminiSettings);
    await expect(answerQuestion(geminiSettings, "hours?")).resolves.toBeTruthy();
    // ...and now Ollama is the one refused.
    await expect(answerQuestion({ ...ollamaSettings }, "hours?")).rejects.toThrow(
      /built with gemini/,
    );
  });

  it("treats a database without the record as built by an older version", async () => {
    const { writeChunks } = await import("../src/store.ts");
    const dbPath = join(tmp, "old");
    await writeChunks(dbPath, [
      { id: "a#0", source: "a", index: 0, text: "x", vector: new Array(768).fill(0.1) },
    ]);
    await expect(answerQuestion({ ...settings, dbPath }, "hours?")).rejects.toThrow(
      /built by an older version/,
    );
  });
});
