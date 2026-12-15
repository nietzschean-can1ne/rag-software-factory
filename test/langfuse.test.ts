import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { answerQuestion } from "../src/answer.ts";
import { loadSettings, type Settings } from "../src/config.ts";
import { ingest } from "../src/ingest.ts";
import { startTelemetry, withSpan } from "../src/telemetry.ts";
import { type FakeOllama, startFakeOllama } from "./helpers/fakeOllama.ts";

interface Received {
  url: string;
  headers: IncomingMessage["headers"];
  body: string;
}

let fake: FakeOllama;
let tmp: string;
let base: Record<string, string>;

beforeAll(async () => {
  fake = await startFakeOllama();
  tmp = await mkdtemp(join(tmpdir(), "bakery-langfuse-"));
  base = { LLM_PROVIDER: "ollama", OLLAMA_HOST: fake.url, DB_PATH: join(tmp, "db") };
  await ingest(loadSettings(base));
});

afterAll(async () => {
  await fake.close();
  await rm(tmp, { recursive: true, force: true });
});

/** A fake Langfuse server that records what the app sends it. */
async function startFakeLangfuse() {
  const received: Received[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      received.push({ url: req.url ?? "", headers: req.headers, body });
      res.setHeader("content-type", "application/json").end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, received, close: () => new Promise((resolve) => server.close(resolve)) };
}

interface OtlpSpan {
  name: string;
  parentSpanId?: string;
  attributes: { key: string; value: Record<string, string | number> }[];
}

function exportedSpans(received: Received[]): OtlpSpan[] {
  return received.flatMap((r) =>
    (JSON.parse(r.body).resourceSpans as { scopeSpans: { spans: OtlpSpan[] }[] }[]).flatMap((rs) =>
      rs.scopeSpans.flatMap((ss) => ss.spans),
    ),
  );
}

const attr = (span: OtlpSpan, key: string) =>
  Object.values(span.attributes.find((a) => a.key === key)?.value ?? {})[0];

describe("Langfuse settings", () => {
  it("is off without keys and defaults to the United States host with keys", () => {
    expect(loadSettings({ ...base }).langfuse).toBeUndefined();
    expect(
      loadSettings({ ...base, LANGFUSE_PUBLIC_KEY: "", LANGFUSE_SECRET_KEY: "" }).langfuse,
    ).toBeUndefined();
    expect(
      loadSettings({ ...base, LANGFUSE_PUBLIC_KEY: "pk-lf-1", LANGFUSE_SECRET_KEY: "sk-lf-1" })
        .langfuse,
    ).toEqual({
      publicKey: "pk-lf-1",
      secretKey: "sk-lf-1",
      baseUrl: "https://us.cloud.langfuse.com",
    });
  });

  it("explains a half-set pair of keys", () => {
    expect(() => loadSettings({ ...base, LANGFUSE_PUBLIC_KEY: "pk-lf-1" })).toThrow(
      /both LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY/,
    );
  });
});

describe("Langfuse export", () => {
  it("sends one question trace to Langfuse when tracing shuts down, and never the keys' values in a span", async () => {
    const langfuse = await startFakeLangfuse();
    const settings: Settings = loadSettings({
      ...base,
      OTEL_TRACES_EXPORTER: "none",
      TRACE_CONTENT: "true",
      LANGFUSE_BASE_URL: `${langfuse.url}/`,
      LANGFUSE_PUBLIC_KEY: "pk-lf-test",
      LANGFUSE_SECRET_KEY: "sk-lf-test",
    });
    const shutdown = startTelemetry(settings);
    await withSpan("ask", {}, () => answerQuestion(settings, "How much is a Comet Croissant?"));
    expect(langfuse.received).toHaveLength(0); // batched: nothing is sent until the flush
    await shutdown();
    await langfuse.close();

    expect(langfuse.received.length).toBeGreaterThan(0);
    const first = langfuse.received[0] as Received;
    expect(first.url).toBe("/api/public/otel/v1/traces");
    expect(first.headers.authorization).toBe(
      `Basic ${Buffer.from("pk-lf-test:sk-lf-test").toString("base64")}`,
    );
    expect(first.headers["x-langfuse-ingestion-version"]).toBe("4");

    const spans = exportedSpans(langfuse.received);
    const root = spans.find((s) => s.name === "ask") as OtlpSpan;
    expect(attr(root, "langfuse.trace.name")).toBe("bakery-question");
    expect(attr(root, "langfuse.observation.input")).toBe("How much is a Comet Croissant?");
    const output = JSON.parse(String(attr(root, "langfuse.observation.output")));
    expect(output.answer).toBe("FAKE ANSWER [1]");
    expect(output.sources).toHaveLength(3);

    const retrieval = spans.find((s) => s.name === "retrieval") as OtlpSpan;
    expect(attr(retrieval, "langfuse.observation.type")).toBe("retriever");
    expect(JSON.parse(String(attr(retrieval, "langfuse.observation.output")))).toHaveLength(3);

    const generation = spans.find((s) => s.name.startsWith("text_completion")) as OtlpSpan;
    expect(attr(generation, "langfuse.observation.type")).toBe("generation");
    expect(attr(generation, "gen_ai.request.model")).toBe("llama3.2");
    expect(attr(generation, "langfuse.observation.metadata.provider")).toBe("ollama");
    expect(attr(generation, "gen_ai.usage.input_tokens")).toBeDefined();
    expect(attr(generation, "gen_ai.usage.output_tokens")).toBeDefined();

    const everything = langfuse.received.map((r) => r.body).join("");
    expect(everything).not.toContain("sk-lf-test");
    expect(everything).not.toContain("pk-lf-test");
  });

  it("sends the ingest command as its own trace", async () => {
    const langfuse = await startFakeLangfuse();
    const settings = loadSettings({
      ...base,
      DB_PATH: join(tmp, "db-ingest"),
      OTEL_TRACES_EXPORTER: "none",
      LANGFUSE_BASE_URL: langfuse.url,
      LANGFUSE_PUBLIC_KEY: "pk-lf-test",
      LANGFUSE_SECRET_KEY: "sk-lf-test",
    });
    const shutdown = startTelemetry(settings);
    await ingest(settings);
    await shutdown();
    await langfuse.close();

    const root = exportedSpans(langfuse.received).find((s) => s.name === "ingest") as OtlpSpan;
    expect(attr(root, "langfuse.trace.name")).toBe("bakery-ingest");
    expect(JSON.parse(String(attr(root, "langfuse.observation.output"))).files).toBeGreaterThan(0);
  });
});
