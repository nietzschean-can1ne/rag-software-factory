import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { PassThrough } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { answerQuestion } from "../src/answer.ts";
import { loadSettings } from "../src/config.ts";
import { chooseModelOnFirstLaunch, parseChoice } from "../src/first-launch.ts";
import { ingest } from "../src/ingest.ts";
import { claudeEnv } from "../src/providers/claude.ts";
import { type FakeClaude, makeFakeClaude } from "./helpers/fakeClaudeApp.ts";
import { type FakeOpenAi, startFakeOpenAi } from "./helpers/fakeOpenAi.ts";

let tmp: string;
let openai: FakeOpenAi;
let claude: FakeClaude;
let logFile: string;
const originalPath = process.env.PATH;
const originalLog = process.env.FAKE_CLAUDE_LOG;

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "bakery-model-choice-"));
  openai = await startFakeOpenAi();
  logFile = join(tmp, "claude-calls.jsonl");
  claude = await makeFakeClaude(tmp, logFile);
});

afterAll(async () => {
  process.env.PATH = originalPath;
  if (originalLog === undefined) delete process.env.FAKE_CLAUDE_LOG;
  else process.env.FAKE_CLAUDE_LOG = originalLog;
  await openai.close();
  await rm(tmp, { recursive: true, force: true });
});

beforeEach(async () => {
  openai.requests.length = 0;
  process.env.PATH = `${claude.dir}${delimiter}${originalPath}`;
  process.env.FAKE_CLAUDE_LOG = logFile;
  await writeFile(logFile, "");
});

/** Claude answers; the fake OpenAI server turns documents into vectors. */
const claudeSettings = (dir: string, extra: Record<string, string> = {}) =>
  loadSettings({
    LLM_PROVIDER: "claude",
    EMBED_PROVIDER: "openai",
    OPENAI_API_KEY: "sk-embed",
    OPENAI_BASE_URL: openai.url,
    DB_PATH: join(tmp, dir),
    ...extra,
  });

describe("first launch", () => {
  async function launch(typed: string[], env: NodeJS.ProcessEnv, isTerminal = true) {
    const envFile = join(tmp, `env-${Math.random()}`);
    await writeFile(envFile, "PORT=2253\nLLM_PROVIDER=\n");
    const input = new PassThrough();
    const output = new PassThrough();
    let shown = "";
    output.on("data", (chunk) => {
      shown += chunk;
    });
    // Type one line each time the question is shown, as a person would.
    let asked = 0;
    output.on("data", (chunk) => {
      if (String(chunk).includes("Which model")) {
        input.write(`${typed[asked++] ?? ""}\n`);
      }
    });
    await chooseModelOnFirstLaunch(env, envFile, input, output, isTerminal);
    return { shown, saved: await readFile(envFile, "utf8") };
  }

  it("asks once, and Enter picks Claude", async () => {
    const env: NodeJS.ProcessEnv = {};
    const { shown, saved } = await launch([""], env);
    expect(shown).toContain(
      "Which model should answer questions? 1) Claude (default) 2) Ollama 3) Gemini 4) OpenAI 5) Grok",
    );
    expect(saved).toBe("PORT=2253\nLLM_PROVIDER=claude\n");
    expect(env.LLM_PROVIDER).toBe("claude");
  });

  it("takes a number, asks again after a typo, and changes nothing else in .env", async () => {
    const env: NodeJS.ProcessEnv = {};
    const { shown, saved } = await launch(["9", "5"], env);
    expect(shown).toContain("Please type 1, 2, 3, 4 or 5");
    expect(saved).toBe("PORT=2253\nLLM_PROVIDER=grok\n");
    expect(parseChoice("Ollama")).toBe("ollama");
    expect(parseChoice("3")).toBe("gemini");
  });

  it("never asks when stdin is not a terminal, or when the setting is already there", async () => {
    for (const [env, isTerminal] of [
      [{}, false],
      [{ LLM_PROVIDER: "ollama" }, true],
    ] as const) {
      const { shown, saved } = await launch([], { ...env }, isTerminal);
      expect(shown).toBe("");
      expect(saved).toBe("PORT=2253\nLLM_PROVIDER=\n");
    }
  });

  it("uses Claude when the setting is empty", () => {
    expect(loadSettings({}).provider).toBe("claude");
    expect(loadSettings({}).embedProvider).toBe("gemini");
    expect(loadSettings({ LLM_PROVIDER: "" }).provider).toBe("claude");
  });
});

// The fake `claude` is a shell script, which Node can only start on Linux and macOS (CI runs Ubuntu).
describe.skipIf(process.platform === "win32")("claude provider", () => {
  it("runs Claude Code with the app's prompt, no tools and the chosen model", async () => {
    const settings = claudeSettings("c1");
    await ingest(settings);
    const answer = await answerQuestion(settings, "What are your hours?");
    expect(answer.answer).toBe("FAKE CLAUDE CODE ANSWER [1]");
    expect(answer.sources.length).toBeGreaterThan(0);
    const [call] = await claude.calls();
    expect(call?.args).toEqual(
      expect.arrayContaining(["-p", "--output-format", "json", "--model", "claude-opus-5-5"]),
    );
    expect(call?.args[call.args.indexOf("--tools") + 1]).toBe("");
    expect(call?.stdin).toContain("What are your hours?");
    // Search used the embedding provider, not Claude.
    expect(openai.requests.some((r) => r.path === "/v1/embeddings")).toBe(true);
    expect(openai.requests.some((r) => r.path === "/v1/chat/completions")).toBe(false);
  });

  it("gives the child process no API key, so it cannot bill per token", async () => {
    process.env.ANTHROPIC_API_KEY = "sk-ant-must-not-leak";
    process.env.ANTHROPIC_AUTH_TOKEN = "token-must-not-leak";
    try {
      const settings = claudeSettings("c2");
      await ingest(settings);
      await answerQuestion(settings, "What are your hours?");
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
      delete process.env.ANTHROPIC_AUTH_TOKEN;
    }
    const [call] = await claude.calls();
    expect(call?.envNames).not.toContain("ANTHROPIC_API_KEY");
    expect(call?.envNames).not.toContain("ANTHROPIC_AUTH_TOKEN");
    expect(call?.envNames).toContain("PATH");
    const cleaned = claudeEnv({ ANTHROPIC_API_KEY: "a", ANTHROPIC_AUTH_TOKEN: "b", HOME: "/h" });
    expect(cleaned).toEqual({ HOME: "/h" });
  });

  it("fails with one plain line naming the other choices when claude is not installed", async () => {
    const empty = join(tmp, "empty");
    await mkdir(empty, { recursive: true });
    process.env.PATH = empty;
    const settings = claudeSettings("c3");
    const error = await answerQuestion(settings, "hours?").catch((e) => e);
    expect(error.message).toMatch(/^Claude is not available: install Claude Code and sign in/);
    expect(error.message).toMatch(/ollama, gemini, openai or grok/);
    expect(error.message).not.toContain("\n");
  });
});

describe("grok provider", () => {
  const grokSettings = (dir: string, extra: Record<string, string> = {}) =>
    loadSettings({
      LLM_PROVIDER: "grok",
      EMBED_PROVIDER: "openai",
      OPENAI_API_KEY: "sk-embed",
      OPENAI_BASE_URL: openai.url,
      XAI_API_KEY: "xai-test-key",
      XAI_BASE_URL: openai.url,
      DB_PATH: join(tmp, dir),
      ...extra,
    });

  it("posts one user message to /chat/completions with the key", async () => {
    const settings = grokSettings("g1");
    await ingest(settings);
    openai.requests.length = 0;
    const answer = await answerQuestion(settings, "What are your hours?");
    expect(answer.answer).toBe("FAKE OPENAI ANSWER [1]");
    const chat = openai.requests.find((r) => r.path === "/v1/chat/completions");
    expect(chat?.authorization).toBe("Bearer xai-test-key");
    expect(chat?.body.model).toBe("grok-4.7");
    expect(((chat?.body.messages ?? []) as { role: string }[]).map((m) => m.role)).toEqual([
      "user",
    ]);
  });

  it("says plainly when the key is missing, without printing keys", async () => {
    const settings = grokSettings("g2", { XAI_API_KEY: "" });
    const error = await answerQuestion(settings, "hours?").catch((e) => e);
    expect(error.message).toContain("XAI_API_KEY is not set");
    expect(error.message).not.toContain("sk-embed");
  });
});
