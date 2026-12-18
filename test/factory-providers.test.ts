import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAgent } from "../factory-runtime/agent.ts";
import { commandGate, runGates, scrubbedEnv } from "../factory-runtime/gates.ts";
import { resolveHarness, runHarness } from "../factory-runtime/harness.ts";
import { modelFor, PROVIDERS, type ProviderName } from "../factory-runtime/providers.ts";
import { runBlueprint } from "../factory-runtime/run.ts";
import { loadFactoryTree } from "../factory-runtime/spec.ts";
import { initTelemetry } from "../src/telemetry.ts";
import { type ChatStep, startFakeChatEndpoint } from "./helpers/fakeChatEndpoint.ts";
import { makeTempRepo } from "./helpers/tempRepo.ts";

const FACTORY_ROOT = new URL("../factory/", import.meta.url).pathname.replace(
  /^\/([A-Za-z]:)/,
  "$1",
);
const KEY = "not-a-real-key";
const HOSTED: ProviderName[] = ["gemini", "openai", "grok"];

let closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const close of closers) await close();
  closers = [];
});
beforeEach(() => {
  // Only the fake server is ever contacted: real keys in the shell are replaced.
  for (const provider of HOSTED) vi.stubEnv(PROVIDERS[provider].keyName ?? "", KEY);
  vi.stubEnv("FACTORY_MODEL", "");
});

async function run(provider: ProviderName, steps: ChatStep[], extra = {}) {
  const fake = await startFakeChatEndpoint(steps);
  closers.push(fake.close);
  const cwd = mkdtempSync(join(tmpdir(), "factory-provider-"));
  writeFileSync(join(cwd, "a.txt"), "hello from a");
  const lines: string[] = [];
  const settled = runAgent({
    host: "http://127.0.0.1:1",
    provider,
    baseUrl: fake.url,
    retryWaitMs: 1,
    model: "some-model",
    prompt: "Do the task.",
    cwd,
    env: { PATH: process.env.PATH },
    timeoutMs: 20_000,
    log: (line) => lines.push(line),
    ...extra,
  }).then(
    (result) => ({ result, error: undefined as Error | undefined }),
    (error: Error) => ({ result: undefined, error }),
  );
  return { fake, lines, ...(await settled) };
}

describe("the providers table", () => {
  it("names a base address, key and default model for each provider", () => {
    for (const [name, provider] of Object.entries(PROVIDERS)) {
      expect(provider.baseUrl, name).toMatch(/^https?:\/\//);
      expect(provider.defaultModel, name).not.toBe("");
    }
    expect(PROVIDERS.ollama.keyName).toBeUndefined();
    expect(PROVIDERS.gemini.keyName).toBe("GEMINI_API_KEY");
    expect(PROVIDERS.openai.keyName).toBe("OPENAI_API_KEY");
    expect(PROVIDERS.grok.keyName).toBe("XAI_API_KEY");
  });

  it("lets FACTORY_MODEL override the default model for hosted providers and Ollama", () => {
    expect(modelFor("grok", {})).toBe(PROVIDERS.grok.defaultModel);
    expect(modelFor("grok", { FACTORY_MODEL: " my-model " })).toBe("my-model");
    const tree = loadFactoryTree(FACTORY_ROOT).tree;
    expect(
      resolveHarness(tree, "foreman", "gemini", { FACTORY_MODEL: "gemini-custom" }).model,
    ).toBe("gemini-custom");
    expect(resolveHarness(tree, "foreman", "ollama", { FACTORY_MODEL: "llama3:8b" }).model).toBe(
      "llama3:8b",
    );
  });
});

describe.each(HOSTED)("agent loop with %s", (provider) => {
  it("runs a native tool call, then returns the plain answer, and counts tokens", async () => {
    const { fake, result, error } = await run(provider, [
      { toolCalls: [{ name: "read_file", arguments: { path: "a.txt" } }] },
      { content: "All done." },
    ]);
    expect(error).toBeUndefined();
    expect(result?.message).toBe("All done.");
    expect(result?.usage).toEqual({ input: 200, output: 40 });
    expect(fake.requests).toHaveLength(2);
    expect(fake.requests[0]?.path).toBe("/v1/chat/completions");
    expect(fake.requests[0]?.authorization).toBe(`Bearer ${KEY}`);
    expect(fake.requests[0]?.body.model).toBe("some-model");
    // The second request carries the call (with its id and string arguments) and the result.
    const sent = fake.requests[1]?.body.messages as Record<string, unknown>[];
    const assistant = sent.find((m) => m.role === "assistant");
    const tool = sent.find((m) => m.role === "tool");
    expect(JSON.stringify(assistant)).toContain('"arguments":"{\\"path\\":\\"a.txt\\"}"');
    expect(tool).toMatchObject({ tool_call_id: "call_0" });
    expect(String(tool?.content)).toContain("hello from a");
  });

  it("still reads a tool call written as text", async () => {
    const text = '{"name":"read_file","arguments":{"path":"a.txt"}}';
    const { fake, result } = await run(provider, [{ content: text }, { content: "Finished." }]);
    expect(result?.message).toBe("Finished.");
    const sent = fake.requests[1]?.body.messages as { role: string; content: string }[];
    expect(sent.at(-1)?.role).toBe("user");
    expect(sent.at(-1)?.content).toContain("hello from a");
  });
});

describe("rate limits and failures", () => {
  it("retries HTTP 429 and then succeeds", async () => {
    const { fake, result, error } = await run("gemini", [{ status: 429 }, { content: "ok" }]);
    expect(error).toBeUndefined();
    expect(result?.message).toBe("ok");
    expect(fake.requests).toHaveLength(2);
  });

  it("gives up after 2 retries with one plain line naming the provider", async () => {
    const { fake, error } = await run("gemini", [{ status: 429 }]);
    expect(fake.requests).toHaveLength(3);
    expect(error?.message).toBe(
      'Gemini answered HTTP 429 after 3 tries: {"error":{"message":"slow down"}}',
    );
    expect(error?.message).not.toContain("\n");
  });

  it("retries HTTP 503 too, but not other errors", async () => {
    const down = await run("openai", [{ status: 503 }, { content: "back" }]);
    expect(down.result?.message).toBe("back");
    const denied = await run("openai", [{ status: 401 }]);
    expect(denied.fake.requests).toHaveLength(1);
    expect(denied.error?.message).toMatch(/^OpenAI answered HTTP 401:/);
  });

  it("fails with one line when the key is missing, before any request", async () => {
    vi.stubEnv("GEMINI_API_KEY", "");
    const { fake, error } = await run("gemini", [{ content: "never" }]);
    expect(error?.message).toBe("Set GEMINI_API_KEY in .env to use Gemini");
    expect(fake.requests).toHaveLength(0);
    vi.stubEnv("XAI_API_KEY", "");
    expect((await run("grok", [{ content: "never" }])).error?.message).toBe(
      "Set XAI_API_KEY in .env to use Grok",
    );
  });

  it("names the hosted provider in timeout errors and reports null usage when omitted", async () => {
    // Endpoint that omits usage and responds cleanly.
    const noUsageServer = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "ok" } }] }));
    });
    await new Promise<void>((resolve) => noUsageServer.listen(0, "127.0.0.1", resolve));
    closers.push(() => new Promise((resolve) => noUsageServer.close(() => resolve())));
    const port = (noUsageServer.address() as { port: number }).port;
    const cwd = mkdtempSync(join(tmpdir(), "factory-provider-nousage-"));
    const lines: string[] = [];
    const ok = await runAgent({
      host: "http://127.0.0.1:1",
      provider: "gemini",
      baseUrl: `http://127.0.0.1:${port}/v1`,
      model: "gemini-4-hydrogen",
      prompt: "Say hi.",
      cwd,
      env: { PATH: process.env.PATH },
      timeoutMs: 20_000,
      log: (line) => lines.push(line),
    });
    expect(ok.usage).toBeNull();
    expect(lines[0]).not.toContain("context 16384");

    // Slow endpoint to verify provider-labeled timeout message.
    const slowServer = createServer(() => {});
    await new Promise<void>((resolve) => slowServer.listen(0, "127.0.0.1", resolve));
    closers.push(() => new Promise((resolve) => slowServer.close(() => resolve())));
    const slowPort = (slowServer.address() as { port: number }).port;
    const slowErr = await runAgent({
      host: "http://127.0.0.1:1",
      provider: "gemini",
      baseUrl: `http://127.0.0.1:${slowPort}/v1`,
      model: "gemini-4-hydrogen",
      prompt: "Say hi.",
      cwd,
      env: { PATH: process.env.PATH },
      timeoutMs: 50,
      log: () => {},
    }).catch((e: unknown) => e);
    expect((slowErr as Error).message).toContain("The Gemini agent timed out");
  });
});

describe("keeping keys safe", () => {
  it("never writes the key to the log or the error, even when the server echoes it", async () => {
    const ok = await run("openai", [
      { toolCalls: [{ name: "read_file", arguments: { path: "a.txt" } }] },
      { content: "done" },
    ]);
    expect(ok.lines.join("\n")).not.toContain(KEY);
    const failed = await run("openai", [{ status: 400 }], {});
    expect(`${failed.lines.join("\n")}${failed.error?.message}`).not.toContain(KEY);
  });

  it("cuts the key out of an error message", async () => {
    vi.stubEnv("OPENAI_API_KEY", "slow down");
    const { error, lines } = await run("openai", [{ status: 400 }]);
    expect(`${lines.join("\n")}${error?.message}`).not.toContain("slow down");
    expect(error?.message).toContain("[key]");
  });

  it("does not pass provider keys or FACTORY_MODEL to the gates", async () => {
    const env = { ...process.env, GEMINI_API_KEY: KEY, OPENAI_API_KEY: KEY, XAI_API_KEY: KEY };
    const cwd = mkdtempSync(join(tmpdir(), "factory-gate-"));
    const probe =
      "node -e \"console.log(['GEMINI_API_KEY','OPENAI_API_KEY','XAI_API_KEY'].map((n) => String(process.env[n])).join('|'))\"";
    const [gate] = await runGates([commandGate("probe", probe, { cwd, env: scrubbedEnv(env) })]);
    expect(gate?.output).toBe("undefined|undefined|undefined");
  });
});

describe("FACTORY_AGENT reaches the loop", () => {
  it.each(HOSTED)(
    "%s: the harness runs our loop with that provider, key and default model",
    async (agent) => {
      const tree = loadFactoryTree(FACTORY_ROOT).tree;
      const harness = resolveHarness(tree, "foreman", agent);
      expect(harness).toMatchObject({
        type: "ollama",
        provider: agent,
        model: PROVIDERS[agent].defaultModel,
      });
      const fake = await startFakeChatEndpoint([{ content: `hello from ${agent}` }]);
      closers.push(fake.close);
      const original = PROVIDERS[agent].baseUrl;
      PROVIDERS[agent].baseUrl = fake.url;
      try {
        const result = await runHarness({
          harness,
          prompt: "Say hello.",
          cwd: mkdtempSync(join(tmpdir(), "factory-harness-")),
          env: { PATH: process.env.PATH },
          timeoutMs: 20_000,
        });
        expect(typeof result === "string" ? result : result.message).toBe(`hello from ${agent}`);
      } finally {
        PROVIDERS[agent].baseUrl = original;
      }
      expect(fake.requests).toHaveLength(1);
      expect(fake.requests[0]?.body.model).toBe(PROVIDERS[agent].defaultModel);
      expect(fake.requests[0]?.authorization).toBe(`Bearer ${KEY}`);
    },
  );

  it("refuses hosted providers before creating a worktree when deps.env lacks the key, and uses deps.env and provider labels when present", async () => {
    const repoRoot = makeTempRepo({
      "package.json": "{}\n",
      "src/server.ts": "export function createAppServer(): void {}\n",
    });
    let fetched = false;
    const missing = await runBlueprint(81, {
      repoRoot,
      factoryRoot: FACTORY_ROOT,
      agent: "gemini",
      env: { PATH: process.env.PATH },
      fetchIssue: async () => {
        fetched = true;
        return { number: 81, title: "t", body: "b", authorAssociation: "OWNER" };
      },
    });
    expect(missing.status).toBe("refused");
    expect(missing.message).toBe("Set GEMINI_API_KEY in .env to use Gemini");
    expect(fetched).toBe(false);
    expect(existsSync(join(repoRoot, ".factory/worktrees/issue-81"))).toBe(false);

    // With key in deps.env (different from process.env) and FACTORY_MODEL in deps.env:
    const fake = await startFakeChatEndpoint([{ content: "- What should the page show?" }]);
    closers.push(fake.close);
    const original = PROVIDERS.gemini.baseUrl;
    PROVIDERS.gemini.baseUrl = fake.url;
    const exporter = new InMemorySpanExporter();
    const shutdown = initTelemetry({ serviceName: "test", exporter, traceContent: false });
    try {
      const result = await runBlueprint(82, {
        repoRoot,
        factoryRoot: FACTORY_ROOT,
        agent: "gemini",
        env: {
          PATH: process.env.PATH,
          GEMINI_API_KEY: "from-deps-env-key",
          FACTORY_MODEL: "gemini-from-deps",
        },
        fetchIssue: async () => ({
          number: 82,
          title: "Add greeting",
          body: "Greet visitors.",
          authorAssociation: "OWNER",
        }),
        commandRunner: () => async () => ({ ok: true, exitCode: 0, output: "ok" }),
      });
      expect(result.status).toBe("not-built");
      expect(result.stages[0]?.harness).toBe("gemini gemini-from-deps");
      expect(fake.requests[0]?.authorization).toBe("Bearer from-deps-env-key");
      expect(fake.requests[0]?.body.model).toBe("gemini-from-deps");
      expect(exporter.getFinishedSpans().map((s) => s.name)).toContain("invoke_agent gemini");
    } finally {
      PROVIDERS.gemini.baseUrl = original;
      await shutdown();
    }
  });
});
