import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type FakeGemini, startFakeGemini } from "./helpers/fakeGemini.ts";
import { type FakeOllama, startFakeOllama } from "./helpers/fakeOllama.ts";
import { appEnv, runNode } from "./helpers/run.ts";

let ollama: FakeOllama;
let gemini: FakeGemini;
let tmp: string;

beforeAll(async () => {
  ollama = await startFakeOllama();
  gemini = await startFakeGemini();
  tmp = await mkdtemp(join(tmpdir(), "bakery-usage-"));
});

afterAll(async () => {
  await ollama.close();
  await gemini.close();
  await rm(tmp, { recursive: true, force: true });
});

const lines = async (file: string) =>
  (await readFile(file, "utf8"))
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>);

describe("usage log (real commands, fake model servers)", () => {
  it("ingest and ask each append lines with provider, model, tokens and command", async () => {
    const dir = join(tmp, "a");
    const env = appEnv({
      LLM_PROVIDER: "ollama",
      OLLAMA_HOST: ollama.url,
      DB_PATH: join(dir, "db"),
    });
    expect((await runNode(["src/ingest.ts"], env)).code).toBe(0);
    expect((await runNode(["src/ask.ts", "When are you open on Sunday?"], env)).code).toBe(0);

    const records = await lines(join(dir, "usage.jsonl"));
    const ingestCalls = records.filter((r) => r.command === "ingest");
    expect(ingestCalls).toHaveLength(5); // one embed call per file
    expect(ingestCalls[0]).toMatchObject({
      provider: "ollama",
      model: "nomic-embed-text",
      kind: "embed",
      inputTokens: null, // no provider reports embedding tokens: never a guess
      outputTokens: null,
    });
    const askCalls = records.filter((r) => r.command === "ask");
    expect(askCalls.map((r) => r.kind)).toEqual(["embed", "generate"]);
    expect(askCalls[1]).toMatchObject({
      provider: "ollama",
      model: "llama3.2",
      inputTokens: 11,
      outputTokens: 5,
    });
    expect(new Date(String(askCalls[1]?.time)).getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  it("npm run usage sums per model, splits today from older days, and honours --days", async () => {
    const dir = join(tmp, "b");
    await mkdir(dir, { recursive: true });
    const log = join(dir, "usage.jsonl");
    const call = (daysAgo: number, model: string, input: number | null, output: number | null) =>
      JSON.stringify({
        time: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
        provider: "gemini",
        model,
        kind: "generate",
        inputTokens: input,
        outputTokens: output,
        command: "ask",
      });
    const content = [
      call(0, "gemini-test-a", 100, 10),
      call(0, "gemini-test-a", 50, 5),
      call(0, "gemini-test-b", null, null),
      call(10, "gemini-test-a", 1000, 100),
      call(40, "gemini-test-a", 99999, 9999), // older than 28 days
    ].join("\n");
    await writeFile(log, `${content}\n`);
    const env = appEnv({ DB_PATH: join(dir, "db") });

    const report = await runNode(["src/show-usage.ts"], env);
    expect(report.code).toBe(0);
    console.log(report.stdout); // the sample shown in the pull request
    const [today, window] = report.stdout.split("Last 28 days");
    expect(today).toMatch(/gemini gemini-test-a\s+2\s+150\s+15/);
    expect(today).toMatch(/gemini gemini-test-b\s+1\s+0\s+0/);
    expect(today).toContain("1 calls reported no token counts");
    expect(window).toMatch(/gemini gemini-test-a\s+3\s+1,150\s+115/);
    expect(window).not.toContain("99,999");
    expect(report.stdout).toContain("only calls made by this app on this computer");
    expect(report.stdout).toContain("https://aistudio.google.com/rate-limit");

    const short = await runNode(["src/show-usage.ts", "--days", "2"], env);
    expect(short.stdout).toContain("Last 2 days");
    expect(short.stdout.split("Last 2 days")[1]).not.toMatch(/1,150/);

    const bad = await runNode(["src/show-usage.ts", "--days", "abc"], env);
    expect(bad.code).toBe(1);
  });

  it("an empty log is not an error", async () => {
    const report = await runNode(
      ["src/show-usage.ts"],
      appEnv({ DB_PATH: join(tmp, "none", "db") }),
    );
    expect(report.code).toBe(0);
    expect(report.stdout).toContain("(no calls)");
  });

  it("a broken log file never breaks an answer, and the report skips bad lines", async () => {
    const dir = join(tmp, "c");
    const env = appEnv({
      LLM_PROVIDER: "ollama",
      OLLAMA_HOST: ollama.url,
      DB_PATH: join(dir, "db"),
    });
    expect((await runNode(["src/ingest.ts"], env)).code).toBe(0);

    // Writing fails when the log path is a folder.
    await rm(join(dir, "usage.jsonl"), { force: true });
    await mkdir(join(dir, "usage.jsonl"));
    const ask = await runNode(["src/ask.ts", "When are you open on Sunday?"], env);
    expect(ask.code).toBe(0);
    expect(ask.stdout).toContain("FAKE ANSWER");
    expect(ask.stderr).toContain("could not write the usage log");

    // Reading skips lines that are not records.
    await rm(join(dir, "usage.jsonl"), { recursive: true });
    await writeFile(join(dir, "usage.jsonl"), 'not json\n{"time":1}\n');
    await appendFile(join(dir, "usage.jsonl"), "");
    const report = await runNode(["src/show-usage.ts"], env);
    expect(report.code).toBe(0);
    expect(report.stdout).toContain("2 unreadable lines");
  });

  it("logs Gemini calls with Gemini's token counts", async () => {
    const dir = join(tmp, "d");
    const env = appEnv({
      LLM_PROVIDER: "gemini",
      GEMINI_API_KEY: "test-key",
      GEMINI_BASE_URL: gemini.url,
      DB_PATH: join(dir, "db"),
    });
    expect((await runNode(["src/ingest.ts"], env)).code).toBe(0);
    expect((await runNode(["src/ask.ts", "When are you open on Sunday?"], env)).code).toBe(0);
    const generate = (await lines(join(dir, "usage.jsonl"))).find((r) => r.kind === "generate");
    expect(generate).toMatchObject({ provider: "gemini", inputTokens: 11, outputTokens: 5 });
  });
});
