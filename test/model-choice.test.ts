import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { PassThrough } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { answerQuestion } from "../src/answer.ts";
import { loadSettings } from "../src/config.ts";
import { AppError } from "../src/errors.ts";
import { chooseModelOnFirstLaunch, parseChoice, saveChoice } from "../src/first-launch.ts";
import { ingest } from "../src/ingest.ts";
import { claudeEnv, createClaude } from "../src/providers/claude.ts";
import { type FakeClaude, makeFakeClaude } from "./helpers/fakeClaudeApp.ts";
import { type FakeOpenAi, startFakeOpenAi } from "./helpers/fakeOpenAi.ts";
import { freePort } from "./helpers/run.ts";

let tmp: string;
let openai: FakeOpenAi;
let claude: FakeClaude;
let logFile: string;
const originalPath = process.env.PATH;
const originalLog = process.env.FAKE_CLAUDE_LOG;
const originalMode = process.env.FAKE_CLAUDE_MODE;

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
  if (originalMode === undefined) delete process.env.FAKE_CLAUDE_MODE;
  else process.env.FAKE_CLAUDE_MODE = originalMode;
  await openai.close();
  await rm(tmp, { recursive: true, force: true });
});

beforeEach(async () => {
  openai.requests.length = 0;
  openai.failWith.clear();
  openai.reply = () => "FAKE OPENAI ANSWER [1]";
  process.env.PATH = `${claude.dir}${delimiter}${originalPath}`;
  process.env.FAKE_CLAUDE_LOG = logFile;
  delete process.env.FAKE_CLAUDE_MODE;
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

  it("asks once, and Enter picks Gemini", async () => {
    const env: NodeJS.ProcessEnv = {};
    const { shown, saved } = await launch([""], env);
    expect(shown).toContain(
      "Which model should answer questions? 1) Gemini (default) 2) Claude 3) Ollama 4) OpenAI 5) Grok",
    );
    expect(saved).toBe("PORT=2253\nLLM_PROVIDER=gemini\n");
    expect(env.LLM_PROVIDER).toBe("gemini");
  });

  it("takes a number, asks again after a typo, and changes nothing else in .env", async () => {
    const env: NodeJS.ProcessEnv = {};
    const { shown, saved } = await launch(["9", "5"], env);
    expect(shown).toContain("Please type 1, 2, 3, 4 or 5 (or press Enter for Gemini).");
    expect(saved).toBe("PORT=2253\nLLM_PROVIDER=grok\n");
    expect(parseChoice("Ollama")).toBe("ollama");
    expect(parseChoice("2")).toBe("claude");
    expect(parseChoice("3")).toBe("ollama");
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

  it("uses Gemini when the setting is empty", () => {
    expect(loadSettings({}).provider).toBe("gemini");
    expect(loadSettings({}).embedProvider).toBe("gemini");
    expect(loadSettings({ LLM_PROVIDER: "" }).provider).toBe("gemini");
    expect(loadSettings({ LLM_PROVIDER: "claude" }).embedProvider).toBe("gemini");
  });

  it("preserves CRLF (carriage return and line feed) line endings in saveChoice", async () => {
    const envFile = join(tmp, "crlf.env");
    await writeFile(envFile, "PORT=2253\r\nLLM_PROVIDER=\r\n");
    saveChoice(envFile, "ollama");
    expect(await readFile(envFile, "utf8")).toBe("PORT=2253\r\nLLM_PROVIDER=ollama\r\n");
  });

  it("returns cleanly without writing .env when stdin reaches EOF (end of file)", async () => {
    const envFile = join(tmp, "eof.env");
    await writeFile(envFile, "PORT=2253\nLLM_PROVIDER=\n");
    const env: NodeJS.ProcessEnv = {};
    const input = new PassThrough();
    const output = new PassThrough();
    input.end();
    await chooseModelOnFirstLaunch(env, envFile, input, output, true);
    expect(env.LLM_PROVIDER).toBeUndefined();
    expect(await readFile(envFile, "utf8")).toBe("PORT=2253\nLLM_PROVIDER=\n");
  });
});

describe("claudeEnv", () => {
  it("strips billing variables regardless of letter casing", () => {
    const cleaned = claudeEnv({
      ANTHROPIC_API_KEY: "a",
      anthropic_api_key: "b",
      Anthropic_Api_Key: "c",
      ANTHROPIC_AUTH_TOKEN: "d",
      anthropic_auth_token: "e",
      Anthropic_Auth_Token: "f",
      HOME: "/h",
      Path: "/bin",
    });
    expect(cleaned).toEqual({ HOME: "/h", Path: "/bin" });
  });
});

describe("claude provider", () => {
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
    process.env.anthropic_auth_token = "token-must-not-leak";
    try {
      const settings = claudeSettings("c2");
      await ingest(settings);
      await answerQuestion(settings, "What are your hours?");
    } finally {
      delete process.env.ANTHROPIC_API_KEY;
      delete process.env.anthropic_auth_token;
    }
    const [call] = await claude.calls();
    const upperNames = (call?.envNames ?? []).map((name) => name.toUpperCase());
    expect(upperNames).not.toContain("ANTHROPIC_API_KEY");
    expect(upperNames).not.toContain("ANTHROPIC_AUTH_TOKEN");
    expect(upperNames).toContain("PATH");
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

  it("explains missing GEMINI_API_KEY for search embeddings when Claude uses the default embedder", async () => {
    const settings = loadSettings({ LLM_PROVIDER: "claude", DB_PATH: join(tmp, "c-no-embed-key") });
    const error = await answerQuestion(settings, "hours?").catch((e) => e);
    expect(error).toBeInstanceOf(AppError);
    expect(error.message).toContain("GEMINI_API_KEY is not set");
    expect(error.message).toContain("embeddings");
    expect(error.message).toContain("EMBED_PROVIDER=ollama");
    expect(error.message).toContain("EMBED_PROVIDER=openai");
  });

  it("handles is_error login and generic errors, malformed JSON, stderr draining, UTF-8 chunks, and timeouts", async () => {
    const settings = claudeSettings("c4");
    await ingest(settings);

    process.env.FAKE_CLAUDE_MODE = "not-logged-in";
    const loginErr = await answerQuestion(settings, "hours?").catch((e) => e);
    expect(loginErr).toBeInstanceOf(AppError);
    expect(loginErr.status).toBe(503);
    expect(loginErr.message).toMatch(/^Claude is not available/);

    process.env.FAKE_CLAUDE_MODE = "api-error";
    const apiErr = await answerQuestion(settings, "hours?").catch((e) => e);
    expect(apiErr).toBeInstanceOf(AppError);
    expect(apiErr.status).toBe(502);
    expect(apiErr.message).toContain("Overloaded upstream service");

    process.env.FAKE_CLAUDE_MODE = "malformed-json";
    const badJson = await answerQuestion(settings, "hours?").catch((e) => e);
    expect(badJson).toBeInstanceOf(AppError);
    expect(badJson.status).toBe(502);
    expect(badJson.message).toContain("unexpected response");

    process.env.FAKE_CLAUDE_MODE = "nonzero-stderr";
    const stderrErr = await answerQuestion(settings, "hours?").catch((e) => e);
    expect(stderrErr).toBeInstanceOf(AppError);
    expect(stderrErr.status).toBe(502);
    expect(stderrErr.message).toContain("exit 2");
    expect(stderrErr.message).toContain("fatal: bad configuration tail");

    process.env.FAKE_CLAUDE_MODE = "utf8-split";
    const utf8 = await answerQuestion(settings, "hours?");
    expect(utf8.answer).toBe("Moonbeam 🌙 — café [1]");

    process.env.FAKE_CLAUDE_MODE = "timeout";
    const shortTimeoutClaude = createClaude(settings, 200);
    const timeoutErr = await shortTimeoutClaude.generate("hours?").catch((e) => e);
    expect(timeoutErr).toBeInstanceOf(AppError);
    expect(timeoutErr.status).toBe(503);
    expect(timeoutErr.message).toContain("timed out");

    const badModel = createClaude(claudeSettings("c4-bad-model", { LLM_MODEL: "bad&model" }));
    const modelErr = await badModel.generate("hours?").catch((e) => e);
    expect(modelErr).toBeInstanceOf(AppError);
    expect(modelErr.status).toBe(503);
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

  it("explains 401/403, 429, 500 with detail, empty answers, and network errors without leaking keys", async () => {
    const settings = grokSettings("g3");
    await ingest(settings);

    openai.failWith.set("/chat/completions", { status: 401, message: "bad key" });
    await expect(answerQuestion(settings, "hours?")).rejects.toThrow(/did not accept the API key/);

    openai.failWith.set("/chat/completions", { status: 403, message: "forbidden" });
    await expect(answerQuestion(settings, "hours?")).rejects.toThrow(/did not accept the API key/);

    openai.failWith.set("/chat/completions", { status: 429, message: "rate limited" });
    await expect(answerQuestion(settings, "hours?")).rejects.toThrow(/too many requests/);

    openai.failWith.set("/chat/completions", {
      status: 500,
      message: "model grok-missing not found",
    });
    const serverErr = await answerQuestion(settings, "hours?").catch((e) => e);
    expect(serverErr).toBeInstanceOf(AppError);
    expect(serverErr.status).toBe(502);
    expect(serverErr.message).toContain("model grok-missing not found");
    expect(serverErr.message).not.toContain("xai-test-key");

    openai.failWith.clear();
    openai.reply = () => "";
    const emptyErr = await answerQuestion(settings, "hours?").catch((e) => e);
    expect(emptyErr).toBeInstanceOf(AppError);
    expect(emptyErr.status).toBe(502);
    expect(emptyErr.message).toContain("did not return an answer");

    const deadPort = await freePort();
    const unreachable = grokSettings("g3", { XAI_BASE_URL: `http://127.0.0.1:${deadPort}/v1` });
    const netErr = await answerQuestion(unreachable, "hours?").catch((e) => e);
    expect(netErr).toBeInstanceOf(AppError);
    expect(netErr.status).toBe(503);
    expect(netErr.message).toContain("Cannot reach xAI");
  });
});
