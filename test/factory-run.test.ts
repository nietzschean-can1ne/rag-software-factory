import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { commandGate, scrubbedEnv } from "../factory/gates.ts";
import { loadFactorySettings } from "../factory/llm.ts";
import { formatSummary, runFactory } from "../factory/run.ts";
import { initTelemetry } from "../src/telemetry.ts";
import { type FakeModel, startFakeModel } from "./helpers/fakeModel.ts";
import { git, makeTempRepo } from "./helpers/tempRepo.ts";
import { GOOD_BODY } from "./helpers/ticketBody.ts";

const KEY = "fake-key-for-tests-123";
let model: FakeModel;

beforeAll(async () => {
  model = await startFakeModel();
});
afterAll(async () => {
  await model.close();
});
beforeEach(() => {
  model.requests.length = 0;
});

const goodEdit =
  "src/greet.ts\n<<<<<<< SEARCH\nexport const greet = () => 'hi';\n=======\nexport const greet = () => 'hello';\n>>>>>>> REPLACE";

function setup(issueNumber: number, body = GOOD_BODY) {
  const repoRoot = makeTempRepo({
    "AGENTS.md": "# rules\n",
    "src/greet.ts": "export const greet = () => 'hi';\n",
    "package.json": "{}\n",
  });
  const settings = loadFactorySettings({
    LLM_PROVIDER: "openai",
    OPENAI_BASE_URL: `${model.url}/v1`,
    LLM_MODEL: "fake-model",
    OPENAI_API_KEY: KEY,
  });
  const deps = {
    repoRoot,
    settings,
    fetchIssue: async (number: number) => ({
      number,
      title: "Greeting",
      authorAssociation: "OWNER",
      body,
    }),
    fix: async () => {},
    env: { ...process.env, OPENAI_API_KEY: KEY },
    // Tiny stand-in gates: the acceptance test is locked in place, and no secret is visible.
    gates: (cwd: string, env: NodeJS.ProcessEnv) => [
      commandGate(
        "check",
        `node -e "const fs=require('fs');process.exit(fs.existsSync('test/acceptance/issue-${issueNumber}.test.ts')&&process.env.OPENAI_API_KEY===undefined?0:1)"`,
        { cwd, env },
      ),
    ],
  };
  return { repoRoot, deps };
}

describe("runFactory (one-shot, fake model, throwaway repo)", () => {
  it("runs the whole flow and leaves a reviewable worktree", async () => {
    model.reply = () => goodEdit;
    const { repoRoot, deps } = setup(7);
    const exporter = new InMemorySpanExporter();
    const shutdown = initTelemetry({ serviceName: "test", exporter, traceContent: false });
    let result: Awaited<ReturnType<typeof runFactory>>;
    let spans: ReturnType<typeof exporter.getFinishedSpans>;
    try {
      result = await runFactory(7, deps);
      spans = exporter.getFinishedSpans();
    } finally {
      await shutdown();
    }

    expect(result.status, result.message).toBe("passed");
    expect(result.changedFiles).toEqual(["src/greet.ts"]);
    const worktree = join(repoRoot, ".factory", "worktrees", "issue-7");
    expect(readFileSync(join(worktree, "src/greet.ts"), "utf8")).toContain("'hello'");
    expect(readFileSync(join(worktree, "test/acceptance/issue-7.test.ts"), "utf8")).toContain(
      'it("greets"',
    );
    // The student's own checkout is untouched, and the acceptance test is locked in a commit.
    expect(readFileSync(join(repoRoot, "src/greet.ts"), "utf8")).toContain("'hi'");
    expect(git(worktree, "log", "--format=%s", "-1").trim()).toBe(
      "Lock acceptance test for issue #7",
    );

    // One model call, with the key in the header only.
    expect(model.requests).toHaveLength(1);
    expect(model.requests[0]?.path).toBe("/v1/chat/completions");
    expect(model.requests[0]?.authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.stringify(model.requests[0]?.body)).not.toContain(KEY);
    expect(JSON.stringify(model.requests[0]?.body)).toContain("src/greet.ts");

    // events.jsonl and spans.
    const events = readFileSync(result.eventsFile, "utf8");
    expect(events).not.toContain(KEY);
    const types = events
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l).type);
    expect(types).toEqual([
      "run.started",
      "ticket.accepted",
      "worktree.created",
      "context.picked",
      "model.called",
      "edits.applied",
      "gate.passed",
      "gate.passed",
      "run.finished",
    ]);
    const names = spans.map((s) => s.name);
    for (const expected of [
      "factory.run",
      "factory.ticket.parse",
      "factory.attempt",
      "chat fake-model",
      "factory.edits.apply",
      "factory.gate",
    ]) {
      expect(names, expected).toContain(expected);
    }
    expect(JSON.stringify(spans.map((s) => s.attributes))).not.toContain(KEY);
    expect(formatSummary(result)).toContain("PASSED");
  });

  it("refuses an edit to a protected file and changes nothing", async () => {
    model.reply = () =>
      'package.json\n<<<<<<< SEARCH\n{}\n=======\n{"scripts":{}}\n>>>>>>> REPLACE';
    const { repoRoot, deps } = setup(8);
    const result = await runFactory(8, deps);
    expect(result.status).toBe("edits-rejected");
    expect(result.message).toContain("package.json");
    expect(result.gates).toEqual([]);
    const kept = readFileSync(join(repoRoot, ".factory/worktrees/issue-8/package.json"), "utf8");
    expect(kept.trim()).toBe("{}");
    expect(readFileSync(result.eventsFile, "utf8")).toContain("edit.refused");
  });

  it("reports a failing gate with its error, and the guard catches a changed locked test", async () => {
    model.reply = () => goodEdit;
    const failing = setup(9);
    const failed = await runFactory(9, {
      ...failing.deps,
      gates: (cwd, env) => [
        commandGate("typecheck", "node -e \"console.error('TS2322: nope');process.exit(2)\"", {
          cwd,
          env,
        }),
      ],
    });
    expect(failed.status).toBe("gates-failed");
    expect(failed.message).toContain('Gate "typecheck" failed');
    expect(failed.message).toContain("TS2322: nope");
    expect(failed.gates.map((g) => g.name)).toEqual(["guard", "typecheck"]);

    // A "formatter" that rewrites the locked test is caught by the guard before any other gate.
    const sneaky = setup(10);
    const caught = await runFactory(10, {
      ...sneaky.deps,
      fix: async (cwd, files) => {
        if (!files.includes("src/greet.ts")) return;
        const { writeFileSync } = await import("node:fs");
        writeFileSync(join(cwd, "test/acceptance/issue-10.test.ts"), "// cheated\n");
      },
    });
    expect(caught.status).toBe("gates-failed");
    expect(caught.gates.map((g) => g.name)).toEqual(["guard"]);
    expect(caught.message).toContain("test/acceptance/issue-10.test.ts");
  });

  it("rejects an incomplete ticket before touching git or the model", async () => {
    const { repoRoot, deps } = setup(11, "### Summary\n\nOnly a summary");
    const result = await runFactory(11, deps);
    expect(result.status).toBe("ticket-rejected");
    expect(result.message).toContain('Missing section "Usage example"');
    expect(model.requests).toHaveLength(0);
    expect(existsSync(join(repoRoot, ".factory/worktrees/issue-11"))).toBe(false);
  });

  it("refuses to start without a model key", () => {
    expect(() => loadFactorySettings({})).toThrow(/GEMINI_API_KEY is not set/);
  });

  it("reads the shared settings: provider, model and the provider's standard key", () => {
    const settings = loadFactorySettings({
      LLM_PROVIDER: "anthropic",
      ANTHROPIC_API_KEY: "k",
      EMBED_PROVIDER: "ollama",
      LLM_MODEL: "claude-test",
    });
    expect(settings.app.provider).toBe("anthropic");
    expect(settings.model).toBe("claude-test");
    expect(() => loadFactorySettings({ LLM_PROVIDER: "openai" })).toThrow(
      /OPENAI_API_KEY is not set/,
    );
    // The old factory-only names are gone: they no longer provide a key.
    expect(() => loadFactorySettings({ FACTORY_MODEL_KEY: "k" })).toThrow(
      /GEMINI_API_KEY is not set/,
    );
  });

  it("scrubbedEnv drops everything not on the allowlist", () => {
    const env = scrubbedEnv({ PATH: "/bin", OPENAI_API_KEY: "x", GITHUB_TOKEN: "y" });
    expect(env).toEqual({ CI: "true", PATH: "/bin" });
  });
});
