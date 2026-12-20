import { existsSync } from "node:fs";
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { formatUsageReport } from "../src/show-usage.ts";
import { recordUsage, trimUsageLog, USAGE_KEEP_DAYS } from "../src/usage.ts";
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

  it("formatUsageReport sums per model, splits today from older days, and honours --days without clock flake", async () => {
    const fixedNow = new Date("2026-06-15T20:00:00Z"); // 1:00 PM Pacific Time on 2026-06-15
    const call = (time: string, model: string, input: number | null, output: number | null) => ({
      time,
      provider: "gemini",
      model,
      kind: "generate" as const,
      inputTokens: input,
      outputTokens: output,
      command: "ask",
    });
    const records = [
      call("2026-06-15T18:00:00Z", "gemini-test-a", 100, 10),
      call("2026-06-15T19:00:00Z", "gemini-test-a", 50, 5),
      call("2026-06-15T19:30:00Z", "gemini-test-b", null, null),
      call("2026-06-05T19:00:00Z", "gemini-test-a", 1000, 100),
      call("2026-05-01T19:00:00Z", "gemini-test-a", 99999, 9999), // older than 28 days
    ];

    const report = formatUsageReport(records, 0, 28, fixedNow);
    const [today, window] = report.split("Last 28 days");
    expect(today).toMatch(/gemini gemini-test-a\s+2\s+150\s+15/);
    expect(today).toMatch(/gemini gemini-test-b\s+1\s+0\s+0/);
    expect(today).toContain("1 calls reported no token counts");
    expect(window).toMatch(/gemini gemini-test-a\s+3\s+1,150\s+115/);
    expect(window).not.toContain("99,999");
    expect(report).toContain("only calls made by this app on this computer");
    expect(report).toContain("https://aistudio.google.com/rate-limit");

    const short = formatUsageReport(records, 0, 2, fixedNow);
    expect(short).toContain("Last 2 days (2026-06-14 to 2026-06-15)");
    expect(short.split("Last 2 days")[1]).not.toMatch(/1,150/);

    const dir = join(tmp, "b");
    await mkdir(dir, { recursive: true });
    const env = appEnv({ DB_PATH: join(dir, "db") });
    const bad = await runNode(["src/show-usage.ts", "--days", "abc"], env);
    expect(bad.code).toBe(1);
  });

  it("computes calendar-day windows accurately across Daylight Saving Time (DST) transitions and tailors the footer", () => {
    // 2026-03-08 is US spring-forward DST; 2026-03-09T07:30:00Z is 00:30 PDT on 2026-03-09.
    const springNow = new Date("2026-03-09T07:30:00Z");
    const ollamaReport = formatUsageReport(
      [
        {
          time: "2026-03-09T07:15:00Z",
          provider: "ollama",
          model: "llama3.2",
          kind: "generate",
          inputTokens: 10,
          outputTokens: 5,
          command: "ask",
        },
      ],
      0,
      3,
      springNow,
    );
    expect(ollamaReport).toContain("Today (2026-03-09)");
    expect(ollamaReport).toContain("Last 3 days (2026-03-07 to 2026-03-09)");
    expect(ollamaReport).not.toContain("aistudio.google.com");
    expect(ollamaReport).toContain("provider's dashboard");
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

describe("usage log trimming", () => {
  const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString();
  const line = (time: string) =>
    JSON.stringify({ time, provider: "gemini", model: "m", kind: "generate", command: "ask" });

  it("drops lines older than USAGE_KEEP_DAYS and keeps recent ones", async () => {
    const file = join(tmp, "trim-a.jsonl");
    const old = line(daysAgo(USAGE_KEEP_DAYS + 1));
    const recent = line(daysAgo(USAGE_KEEP_DAYS - 1));
    await writeFile(file, `${old}\n${recent}\n`);
    await trimUsageLog(file);
    expect((await readFile(file, "utf8")).trim().split("\n")).toEqual([recent]);
    expect(existsSync(`${file}.tmp`)).toBe(false);
  });

  it("keeps a malformed line instead of crashing", async () => {
    const file = join(tmp, "trim-b.jsonl");
    const old = line(daysAgo(USAGE_KEEP_DAYS + 5));
    await writeFile(file, `not json\n${old}\n`);
    await trimUsageLog(file);
    expect(await readFile(file, "utf8")).toBe("not json\n");
  });

  it("ignores a missing log, and recordUsage trims before its first append", async () => {
    await trimUsageLog(join(tmp, "does-not-exist.jsonl"));
    const file = join(tmp, "trim-c.jsonl");
    const recent = line(daysAgo(1));
    await writeFile(file, `${line(daysAgo(200))}\n${recent}\n`);
    await recordUsage(file, {
      provider: "gemini",
      model: "m",
      kind: "embed",
      inputTokens: null,
      outputTokens: null,
    });
    const kept = (await readFile(file, "utf8")).trim().split("\n");
    expect(kept).toHaveLength(2);
    expect(kept[0]).toBe(recent);
  });
});
