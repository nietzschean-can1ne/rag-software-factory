import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { answerQuestion } from "../src/answer.ts";
import { loadSettings, type Settings } from "../src/config.ts";
import { ingest } from "../src/ingest.ts";
import { embed } from "../src/llm.ts";
import { initTelemetry, withSpan } from "../src/telemetry.ts";
import { type FakeAnthropic, startFakeAnthropic } from "./helpers/fakeAnthropic.ts";
import { type FakeGemini, startFakeGemini } from "./helpers/fakeGemini.ts";
import { type FakeOpenAi, startFakeOpenAi } from "./helpers/fakeOpenAi.ts";
import { appEnv, runNode } from "./helpers/run.ts";

const KEY = "sk-test-key-123";
let openai: FakeOpenAi;
let anthropic: FakeAnthropic;
let gemini: FakeGemini;
let tmp: string;

beforeAll(async () => {
  openai = await startFakeOpenAi();
  anthropic = await startFakeAnthropic();
  gemini = await startFakeGemini();
  tmp = await mkdtemp(join(tmpdir(), "bakery-providers-"));
});

afterAll(async () => {
  await Promise.all([openai.close(), anthropic.close(), gemini.close()]);
  await rm(tmp, { recursive: true, force: true });
});

beforeEach(() => {
  for (const fake of [openai, anthropic, gemini]) fake.requests.length = 0;
  openai.failWith.clear();
  anthropic.failWith = undefined;
});

const openaiSettings = (dir: string): Settings =>
  loadSettings({
    LLM_PROVIDER: "openai",
    OPENAI_API_KEY: KEY,
    OPENAI_BASE_URL: openai.url,
    DB_PATH: join(tmp, dir),
  });

const claudeSettings = (dir: string): Settings =>
  loadSettings({
    LLM_PROVIDER: "anthropic",
    EMBED_PROVIDER: "gemini",
    ANTHROPIC_API_KEY: KEY,
    ANTHROPIC_BASE_URL: anthropic.url,
    GEMINI_API_KEY: "g-key",
    GEMINI_BASE_URL: gemini.url,
    DB_PATH: join(tmp, dir),
  });

describe("settings", () => {
  it("reads the shared names, and EMBED_PROVIDER defaults to LLM_PROVIDER", () => {
    const s = loadSettings({
      LLM_PROVIDER: "openai",
      OPENAI_API_KEY: " k ",
      LLM_MODEL: "m",
      LLM_EMBED_MODEL: "e",
    });
    expect([s.provider, s.embedProvider, s.openaiApiKey, s.model, s.embedModel]).toEqual([
      "openai",
      "openai",
      "k",
      "m",
      "e",
    ]);
    expect(
      loadSettings({ LLM_PROVIDER: "anthropic", EMBED_PROVIDER: "ollama" }).embedProvider,
    ).toBe("ollama");
  });

  it("stops with a clear message when Claude has no embed provider", () => {
    expect(() => loadSettings({ LLM_PROVIDER: "anthropic" })).toThrow(
      /Claude has no embedding model.*EMBED_PROVIDER=gemini/,
    );
    expect(() => loadSettings({ LLM_PROVIDER: "anthropic", EMBED_PROVIDER: "anthropic" })).toThrow(
      /Claude has no embedding model/,
    );
    expect(() => loadSettings({ EMBED_PROVIDER: "mistral" })).toThrow(
      /EMBED_PROVIDER must be "gemini", "openai" or "ollama", got "mistral"/,
    );
  });
});

describe("OpenAI", () => {
  it("asks for 768-number vectors with a bearer key, and keeps input order", async () => {
    const settings = openaiSettings("o1");
    const vectors = await embed(settings, "document", ["croissant", "baguette", "rye bread"]);
    expect(vectors).toHaveLength(3);
    expect(vectors.every((v) => v.length === 768)).toBe(true);
    const call = openai.requests[0];
    expect(call?.path).toBe("/v1/embeddings");
    expect(call?.authorization).toBe(`Bearer ${KEY}`);
    expect(call?.body).toMatchObject({
      model: "text-embedding-3-small",
      dimensions: 768,
      input: ["croissant", "baguette", "rye bread"],
    });
    // The fake answers in reverse order: the first vector must still belong to the first text.
    const [first] = await embed(settings, "query", ["croissant"]);
    expect(vectors[0]).toEqual(first);
  });

  it("answers a question end to end and records the provider on the spans", async () => {
    const settings = openaiSettings("o2");
    await ingest(settings);
    const exporter = new InMemorySpanExporter();
    const shutdown = initTelemetry({ serviceName: "test", exporter, traceContent: false });
    const answer = await withSpan("ask", {}, () =>
      answerQuestion(settings, "What are your hours?"),
    );
    const spans = exporter.getFinishedSpans();
    await shutdown();
    expect(answer.answer).toContain("FAKE OPENAI ANSWER");
    const chat = openai.requests.find((r) => r.path === "/v1/chat/completions");
    expect(chat?.body.model).toBe("gpt-6-luna");
    expect(chat?.body).not.toHaveProperty("temperature");
    expect(JSON.stringify(spans.map((s) => s.attributes))).not.toContain(KEY);
    expect(spans.map((s) => s.name)).toContain("embeddings text-embedding-3-small");
    expect(spans.map((s) => s.name)).toContain("text_completion gpt-6-luna");
    const completion = spans.find((s) => s.name.startsWith("text_completion "));
    expect(completion?.attributes["gen_ai.request.temperature"]).toBeUndefined();
  });

  it("honours LLM_MODEL and LLM_EMBED_MODEL", async () => {
    const settings = { ...openaiSettings("o3"), model: "my-chat", embedModel: "my-embed" };
    await embed(settings, "query", ["hi"]);
    expect(openai.requests[0]?.body.model).toBe("my-embed");
  });

  it("explains missing key, bad key, rate limit and no credits", async () => {
    const settings = openaiSettings("o4");
    await ingest(settings);
    openai.failWith.set("/chat/completions", { status: 401, message: "Incorrect API key" });
    await expect(answerQuestion(settings, "hours?")).rejects.toThrow(/did not accept the API key/);
    openai.failWith.set("/chat/completions", { status: 429, message: "slow down" });
    await expect(answerQuestion(settings, "hours?")).rejects.toThrow(/too many requests/);
    openai.failWith.set("/chat/completions", {
      status: 429,
      message: "quota",
      code: "insufficient_quota",
    });
    await expect(answerQuestion(settings, "hours?")).rejects.toThrow(/no credits left/);
    openai.failWith.set("/chat/completions", { status: 500, message: "boom" });
    const error = await answerQuestion(settings, "hours?").catch((e) => e);
    expect(error.status).toBe(502);
    expect(error.message).not.toContain(KEY);

    const env = appEnv({ LLM_PROVIDER: "openai", DB_PATH: join(tmp, "nokey"), OPENAI_API_KEY: "" });
    const result = await runNode(["src/ask.ts", "hi"], env);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("OPENAI_API_KEY is not set");
  });
});

describe("Anthropic with another provider for search", () => {
  it("embeds with the embed provider and answers with Claude", async () => {
    const settings = claudeSettings("a1");
    await ingest(settings);
    const exporter = new InMemorySpanExporter();
    const shutdown = initTelemetry({ serviceName: "test", exporter, traceContent: false });
    const answer = await withSpan("ask", {}, () =>
      answerQuestion(settings, "What are your hours?"),
    );
    const spans = exporter.getFinishedSpans();
    await shutdown();
    expect(answer.answer).toBe("FAKE CLAUDE ANSWER [1]"); // the thinking block is skipped
    expect(gemini.requests.some((r) => r.path.endsWith(":batchEmbedContents"))).toBe(true);
    expect(gemini.requests.some((r) => r.path.endsWith(":generateContent"))).toBe(false);
    const call = anthropic.requests[0];
    expect(call?.path).toBe("/v1/messages");
    expect(call?.apiKey).toBe(KEY);
    expect(call?.version).toBe("2023-06-01");
    expect(call?.body).toMatchObject({ model: "claude-haiku-5-5" });
    expect(call?.body).toHaveProperty("max_tokens");
    expect(call?.body).not.toHaveProperty("temperature");
    const providerOf = (prefix: string) =>
      spans.find((s) => s.name.startsWith(prefix))?.attributes["gen_ai.provider.name"];
    expect(providerOf("embeddings ")).toBe("gemini");
    expect(providerOf("text_completion ")).toBe("anthropic");
    const completion = spans.find((s) => s.name.startsWith("text_completion "));
    expect(completion?.attributes["gen_ai.request.temperature"]).toBeUndefined();
  });

  it("keys the stale-database check on the embed provider, not the answer provider", async () => {
    const settings = claudeSettings("a2");
    await ingest(settings);
    // Same embed provider and model, different answer provider: the database still matches.
    const geminiOnly = loadSettings({
      LLM_PROVIDER: "gemini", // the default answer provider is now Claude
      GEMINI_API_KEY: "g-key",
      GEMINI_BASE_URL: gemini.url,
      DB_PATH: settings.dbPath,
    });
    await expect(answerQuestion(geminiOnly, "hours?")).resolves.toBeTruthy();
    // A different embed provider is refused.
    await expect(
      answerQuestion({ ...openaiSettings("a2"), dbPath: settings.dbPath }, "hours?"),
    ).rejects.toThrow(/built with gemini.*now set to openai.*npm run ingest/);
  });

  it("explains missing key, bad key, rate limit and no credits", async () => {
    const settings = claudeSettings("a3");
    await ingest(settings);
    anthropic.failWith = { status: 401, message: "invalid x-api-key" };
    await expect(answerQuestion(settings, "hours?")).rejects.toThrow(/did not accept the API key/);
    anthropic.failWith = { status: 429, message: "rate_limit" };
    await expect(answerQuestion(settings, "hours?")).rejects.toThrow(/too many requests/);
    anthropic.failWith = { status: 400, message: "Your credit balance is too low" };
    await expect(answerQuestion(settings, "hours?")).rejects.toThrow(/no credits left/);
    anthropic.failWith = { status: 529, message: "overloaded" };
    const error = await answerQuestion(settings, "hours?").catch((e) => e);
    expect(error.status).toBe(502);

    const env = appEnv({
      LLM_PROVIDER: "anthropic",
      EMBED_PROVIDER: "gemini",
      GEMINI_API_KEY: "g-key",
      GEMINI_BASE_URL: gemini.url,
      ANTHROPIC_API_KEY: "",
      DB_PATH: join(tmp, "nokey2"),
    });
    const result = await runNode(["src/ask.ts", "hi"], env);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("ANTHROPIC_API_KEY is not set");
  });
});
