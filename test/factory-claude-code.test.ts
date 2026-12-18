import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  claudeArgs,
  claudeEnv,
  parseClaudeJson,
  runClaudeCode,
} from "../factory-runtime/claude-code-agent.ts";
import { factoryAgent } from "../factory-runtime/extensions/factory-agent.ts";
import { chooseFactoryAgent, parseChoice } from "../factory-runtime/extensions/first-launch.ts";
import { type HarnessCall, resolveHarness } from "../factory-runtime/harness.ts";
import { issueComment } from "../factory-runtime/report.ts";
import { runBlueprint } from "../factory-runtime/run.ts";
import { loadFactoryTree } from "../factory-runtime/spec.ts";
import { makeFakeClaude } from "./helpers/fakeClaude.ts";
import { makeTempRepo } from "./helpers/tempRepo.ts";

// The fake `claude` is a script with a shebang line, which Windows cannot run as a command.
const onUnixLike = process.platform !== "win32";
const FACTORY_ROOT = new URL("../factory/", import.meta.url).pathname.replace(
  /^\/([A-Za-z]:)/,
  "$1",
);

function call(overrides: Partial<HarnessCall> = {}, env: NodeJS.ProcessEnv = {}): HarnessCall {
  return {
    harness: { type: "claude-code", model: "claude-opus-5-5", effort: "medium", auth: null },
    prompt: "# Stage: triage\nDo it.",
    cwd: mkdtempSync(join(tmpdir(), "claude-cwd-")),
    env,
    timeoutMs: 60_000,
    maxTurns: 8,
    ...overrides,
  };
}

describe("FACTORY_AGENT: the mode switch", () => {
  it("defaults to claude and accepts the five names", () => {
    expect(factoryAgent({})).toBe("claude");
    expect(factoryAgent({ FACTORY_AGENT: "" })).toBe("claude");
    for (const name of ["claude", "ollama", "gemini", "openai", "grok"]) {
      expect(factoryAgent({ FACTORY_AGENT: name })).toBe(name);
    }
    expect(() => factoryAgent({ FACTORY_AGENT: "gpt" })).toThrow(/not one of/);
  });

  it("claude runs Claude Code with the model and effort from factory.yaml; the others run our loop", () => {
    const tree = loadFactoryTree(FACTORY_ROOT).tree;
    expect(resolveHarness(tree, "triager", "claude")).toMatchObject({
      type: "claude-code",
      model: "claude-opus-5-5",
      effort: "medium",
    });
    expect(resolveHarness(tree, "triager", "ollama")).toMatchObject({
      type: "ollama",
      model: "qwen2.5-coder:14b",
    });
    expect(resolveHarness(tree, "triager", "grok")).toMatchObject({
      type: "ollama",
      provider: "grok",
    });
  });
});

describe("the first-launch question", () => {
  it("reads the answer: Enter is Claude, a number or a name picks one, anything else is asked again", () => {
    expect(parseChoice("")).toBe("claude");
    expect(parseChoice("2")).toBe("ollama");
    expect(parseChoice("5")).toBe("grok");
    expect(parseChoice(" Gemini ")).toBe("gemini");
    expect(parseChoice("9")).toBeUndefined();
    expect(parseChoice("banana")).toBeUndefined();
  });

  it("asks once at a terminal and saves the answer to .env", async () => {
    const envFile = join(mkdtempSync(join(tmpdir(), "first-launch-")), ".env");
    writeFileSync(envFile, "OLLAMA_HOST=x");
    const asked: string[] = [];
    const env: NodeJS.ProcessEnv = {};
    const answers = ["9", "3"];
    const agent = await chooseFactoryAgent(env, {
      envFile,
      isTerminal: true,
      ask: async (question) => {
        asked.push(question);
        return answers.shift() ?? "";
      },
    });
    expect(agent).toBe("gemini");
    expect(asked[0]).toContain(
      "Which model should the factory use? 1) Claude (default) 2) Ollama 3) Gemini 4) OpenAI 5) Grok",
    );
    expect(readFileSync(envFile, "utf8")).toBe("OLLAMA_HOST=x\nFACTORY_AGENT=gemini\n");
    // Next launch the file is loaded into the environment, so nothing is asked.
    const again = await chooseFactoryAgent(
      { FACTORY_AGENT: "gemini" },
      {
        envFile,
        isTerminal: true,
        ask: async () => {
          throw new Error("must not ask");
        },
      },
    );
    expect(again).toBe("gemini");
  });

  it("Enter picks Claude, and without a terminal it never asks and never writes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "first-launch-"));
    const withEnter = await chooseFactoryAgent(
      {},
      {
        envFile: join(dir, ".env"),
        isTerminal: true,
        ask: async () => "",
      },
    );
    expect(withEnter).toBe("claude");
    expect(readFileSync(join(dir, ".env"), "utf8")).toBe("FACTORY_AGENT=claude\n");
    const noTerminal = await chooseFactoryAgent(
      {},
      {
        envFile: join(dir, "other.env"),
        isTerminal: false,
        ask: async () => {
          throw new Error("must not ask");
        },
      },
    );
    expect(noTerminal).toBe("claude");
    expect(existsSync(join(dir, "other.env"))).toBe(false);
  });
});

describe("the claude command line", () => {
  it("gives read-only tools to triage and handoff", () => {
    const args = claudeArgs(call({ readOnly: true }));
    expect(args).toEqual(
      expect.arrayContaining(["-p", "--output-format", "json", "--model", "claude-opus-5-5"]),
    );
    expect(args[args.indexOf("--effort") + 1]).toBe("medium");
    expect(args[args.indexOf("--max-turns") + 1]).toBe("8");
    expect(args[args.indexOf("--tools") + 1]).toBe("Read,Glob,Grep");
    expect(args[args.indexOf("--allowedTools") + 1]).toBe("Read,Glob,Grep");
    expect(args).not.toContain("--dangerously-skip-permissions");
    expect(args).not.toContain("--bare");
  });

  it("adds Edit, Write and only the allowed commands to write-tests and implement", () => {
    const args = claudeArgs(
      call({
        testCommand: "npx vitest run test/acceptance/issue-5.test.ts",
        formatCommand: "npm run format",
      }),
    );
    const allowed = args[args.indexOf("--allowedTools") + 1]?.split(",");
    expect(allowed).toEqual([
      "Read",
      "Glob",
      "Grep",
      "Edit",
      "Write",
      "Bash(npx vitest run test/acceptance/issue-5.test.ts)",
      "Bash(npm run verify)",
      "Bash(npm run format)",
    ]);
    expect(args.join(" ")).not.toMatch(/WebFetch|WebSearch|git push/);
  });

  it("resumes a session with --resume", () => {
    const args = claudeArgs(call(), "session-9");
    expect(args.slice(-2)).toEqual(["--resume", "session-9"]);
  });

  it("removes ANTHROPIC_API_KEY and ANTHROPIC_AUTH_TOKEN, in any letter case, and keeps the rest", () => {
    const clean = claudeEnv({
      ANTHROPIC_API_KEY: "sk-ant-x",
      anthropic_auth_token: "tok",
      ANTHROPIC_BASE_URL: "keep",
      HOME: "/home/me",
    });
    expect(clean).toEqual({ ANTHROPIC_BASE_URL: "keep", HOME: "/home/me" });
  });
});

describe("reading Claude Code's JSON", () => {
  const ok = {
    type: "result",
    subtype: "success",
    is_error: false,
    result: "ready",
    session_id: "s1",
    num_turns: 3,
    total_cost_usd: 0.42,
    usage: {
      input_tokens: 2,
      cache_creation_input_tokens: 50,
      cache_read_input_tokens: 100,
      output_tokens: 7,
    },
  };

  it("reads the text, turns, tokens (cached ones included), price and session id", () => {
    expect(parseClaudeJson(JSON.stringify(ok))).toEqual({
      message: "ready",
      usage: { input: 152, output: 7 },
      sessionId: "s1",
      turns: 3,
      apiPriceUsd: 0.42,
    });
  });

  it("reports a stop at the turn limit and a returned error", () => {
    const limit = parseClaudeJson(
      JSON.stringify({ ...ok, subtype: "error_max_turns", is_error: true }),
      8,
    );
    expect(limit.error).toMatch(/turn limit \(3 turns, limit 8\)/);
    const failed = parseClaudeJson(
      JSON.stringify({
        ...ok,
        subtype: "success",
        is_error: true,
        result: "Credit balance is too low",
      }),
    );
    expect(failed.error).toMatch(/Credit balance is too low/);
  });

  it("refuses text that is not the JSON result", () => {
    expect(() => parseClaudeJson("Welcome to Claude Code")).toThrow(/did not print JSON/);
    expect(() => parseClaudeJson('{"type":"system"}')).toThrow(/not a result/);
  });
});

describe.skipIf(!onUnixLike)("runClaudeCode with a fake claude on the PATH", () => {
  const withFake = (fake: ReturnType<typeof makeFakeClaude>, extra: NodeJS.ProcessEnv = {}) => ({
    PATH: `${fake.dir}${delimiter}${process.env.PATH}`,
    ...extra,
  });

  it("sends the prompt on standard input and keeps the keys away from claude", async () => {
    const fake = makeFakeClaude();
    const result = await runClaudeCode(
      call(
        { readOnly: true },
        withFake(fake, { ANTHROPIC_API_KEY: "sk-ant-x", ANTHROPIC_AUTH_TOKEN: "t" }),
      ),
    );
    expect(result).toMatchObject({
      message: "ok",
      sessionId: "session-1",
      turns: 2,
      apiPriceUsd: 0.5,
    });
    expect(result.usage).toEqual({ input: 1110, output: 20 });
    const [sent] = fake.calls();
    expect(sent?.prompt).toContain("# Stage: triage");
    expect(sent?.env).toEqual({});
  });

  it("repairs by resuming the same session, not by starting a new one", async () => {
    const fake = makeFakeClaude([{}, {}]);
    let checks = 0;
    const result = await runClaudeCode(
      call(
        {
          testCommand: "npm test",
          finalCheck: async () => (++checks === 1 ? "src/a.ts(1,1): error TS2304" : null),
        },
        withFake(fake),
      ),
    );
    const calls = fake.calls();
    expect(calls).toHaveLength(2);
    expect(calls[0]?.args).not.toContain("--resume");
    expect(calls[1]?.args.slice(-2)).toEqual(["--resume", "session-1"]);
    expect(calls[1]?.prompt).toContain("error TS2304");
    expect(result.turns).toBe(4);
    expect(result.apiPriceUsd).toBeCloseTo(1);
  });

  it("fails with the turn-limit message and with a returned error", async () => {
    const limit = makeFakeClaude([{ json: { subtype: "error_max_turns", is_error: true } }]);
    await expect(runClaudeCode(call({}, withFake(limit)))).rejects.toThrow(/turn limit/);
    const broken = makeFakeClaude([{ json: { is_error: true, result: "Not logged in" } }]);
    await expect(runClaudeCode(call({}, withFake(broken)))).rejects.toThrow(/Not logged in/);
  });
});

describe.skipIf(!onUnixLike)("a whole run in Claude mode with a fake claude", () => {
  const SPEC = `ready
## Spec
### Behavior 1: health address
- Input: GET /api/health
- Expected result: status 200 and {"status":"ok"}
- Where to change it: src/server.ts, \`createAppServer\``;
  const TEST = `import { expect, it } from "vitest";
import { health } from "../../src/health.ts";
it("answers ok", () => {
  expect(health()).toEqual({ status: "ok" });
});
`;

  function setup(signedIn = true) {
    const fake = makeFakeClaude(
      [
        { json: { result: SPEC } },
        {
          write: { "test/acceptance/issue-31.test.ts": TEST },
          json: { result: "Wrote the test." },
        },
        { write: { "src/health.ts": 'export const health = () => ({ status: "ok" });\n' } },
        { json: { result: "Report: added a health address." } },
      ],
      signedIn,
    );
    const repoRoot = makeTempRepo({
      "package.json": "{}\n",
      "src/server.ts": "export function createAppServer(): string[] {\n  return ['/api/ask'];\n}\n",
    });
    const deps = {
      repoRoot,
      factoryRoot: FACTORY_ROOT,
      env: { PATH: `${fake.dir}${delimiter}${process.env.PATH}`, ANTHROPIC_API_KEY: "sk-ant-x" },
      fetchIssue: async () => ({
        number: 31,
        title: "Add a health address",
        body: "I would like a health address.\n\nOpening /api/health should show ok.\nIt belongs in src/server.ts.",
        authorAssociation: "OWNER",
      }),
      commandRunner: (cwd: string) => async (command: string) => {
        if (command.startsWith("npx vitest run")) {
          const built = existsSync(join(cwd, "src/health.ts"));
          return { ok: built, exitCode: built ? 0 : 1, output: built ? "1 passed" : "1 failed" };
        }
        return { ok: true, exitCode: 0, output: "ok" };
      },
    };
    return { fake, deps };
  }

  it("runs every stage with claude, no key reaches it, and the comment shows mode, model and tokens", async () => {
    const { fake, deps } = setup();
    const result = await runBlueprint(31, deps);
    expect(result.status).toBe("finished");
    const calls = fake.calls();
    expect(calls).toHaveLength(4);
    for (const sent of calls) {
      expect(sent.env).toEqual({});
      expect(sent.args[sent.args.indexOf("--model") + 1]).toBe("claude-opus-5-5");
    }
    const tools = calls.map((c) => c.args[c.args.indexOf("--tools") + 1]);
    expect(tools).toEqual([
      "Read,Glob,Grep",
      "Read,Glob,Grep,Edit,Write,Bash",
      "Read,Glob,Grep,Edit,Write,Bash",
      "Read,Glob,Grep",
    ]);
    const comment = issueComment(result);
    expect(comment).toContain("Claude Code, signed in with a Claude subscription");
    expect(comment).toContain("claude-opus-5-5");
    expect(comment).toContain("not billed on a subscription");
    expect(comment).toContain("| triage | claude-opus-5-5 |");
  });

  it("stops with one clear line when Claude Code is not signed in", async () => {
    const { fake, deps } = setup(false);
    const result = await runBlueprint(31, deps);
    expect(result.status).toBe("refused");
    expect(result.message).toContain(
      "Claude Code is not installed / not signed in on this PC: run claude and sign in",
    );
    expect(fake.calls()).toHaveLength(0);
  });
});
