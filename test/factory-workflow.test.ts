import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** A workflow file, with Windows line endings turned into plain ones. */
function workflow(name: string): string {
  return readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8").replace(
    /\r\n/g,
    "\n",
  );
}

describe("GitHub workflows and the self-hosted runner", () => {
  it("runs only the factory's build job on the student's computer", () => {
    const factory = workflow("factory.yml");
    expect(factory.match(/runs-on: self-hosted/g)).toHaveLength(1);
    // The job that decides who may start a run stays on GitHub's own computers.
    const gate = factory.slice(factory.indexOf("  gate:"), factory.indexOf("  build:"));
    expect(gate).toContain("runs-on: ubuntu-latest");
  });

  it("retries on a push to main through factory.yml, with no hidden markers or second build job", () => {
    const retry = workflow("factory-retry.yml");
    expect(retry).toContain("branches: [main]");
    expect(retry).toContain("gh workflow run factory.yml");
    expect(retry).not.toContain("self-hosted");
    expect(retry).not.toContain("npm ci");
    expect(workflow("factory.yml")).not.toMatch(/auto_attempt|marker|<!--/);
    // A /factory comment still reruns, and shares the per-issue queue with the retry.
    expect(workflow("factory.yml")).toContain("issue_comment:");
    expect(workflow("factory.yml")).toContain("group: factory-issue-");
  });

  it("never lets the automatic checks reach a self-hosted runner", () => {
    expect(workflow("ci.yml")).not.toContain("self-hosted");
    expect(workflow("ci-full.yml")).not.toContain("self-hosted");
  });

  it("checks on Ubuntu only and keeps the browser screenshots switched off", () => {
    const ci = workflow("ci.yml");
    expect(ci).toContain("os: [ubuntu-latest]");
    expect(ci).not.toMatch(/os: \[[^\]]*(windows|macos)/);
    // Both screenshot jobs stay defined but skipped (turned off 2026-12-15 to speed up checks).
    expect(ci.slice(ci.indexOf("  browser:"), ci.indexOf("    name: browser"))).toContain(
      "if: false",
    );
    expect(ci.slice(ci.indexOf("  screenshots-comment:"))).toContain("${{ false && ");
  });

  it("keeps the full checks in ci-full.yml, started only by hand", () => {
    const full = workflow("ci-full.yml");
    expect(full).toMatch(/\non:\n {2}workflow_dispatch:\n\npermissions:/);
    expect(full).toContain("os: [ubuntu-latest, windows-latest, macos-latest]");
    expect(full).toContain("{ os: windows-latest, name: windows }");
    expect(full).toContain("{ os: macos-latest, name: macos }");
    expect(full).not.toContain("if: false");
  });

  it("starts a new issue only for the owner, a member or a collaborator", () => {
    const factory = workflow("factory.yml");
    expect(factory).toContain("types: [opened, labeled, edited]");
    expect(factory).toContain("OWNER|MEMBER|COLLABORATOR)");
  });

  it("needs no API key, no Gemini install and no jq on the runner", () => {
    const factory = workflow("factory.yml");
    // ANTHROPIC_API_KEY appears only in the check that refuses it (see the next test).
    expect(factory).not.toMatch(/GEMINI|gemini|OPENAI_API_KEY|secrets\./);
    expect(factory.replace(/\$\{ANTHROPIC_API_KEY:-\}/g, "")).not.toMatch(
      /ANTHROPIC_API_KEY\b[^ ]/,
    );
    expect(factory).not.toContain("jq -r");
  });

  it("in Claude mode (the default) checks that claude is signed in and refuses an API key", () => {
    const factory = workflow("factory.yml");
    expect(factory).toContain("FACTORY_AGENT: ${{ vars.FACTORY_AGENT }}");
    const build = factory.slice(factory.indexOf("  build:"));
    const check = build.indexOf("Check that Claude Code is installed and signed in");
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(build.indexOf("actions/checkout"));
    expect(build).toContain("if: env.FACTORY_AGENT == '' || env.FACTORY_AGENT == 'claude'");
    expect(build).toContain(
      "Claude Code is not installed / not signed in on this PC: run claude and sign in",
    );
    expect(build).toContain('[ -n "${ANTHROPIC_API_KEY:-}" ]');
  });

  it("checks Ollama and the model first, in Ollama mode", () => {
    const factory = workflow("factory.yml");
    expect(factory).toContain("http://localhost:11434/api/tags");
    expect(factory).toContain("qwen2.5-coder:14b");
    const build = factory.slice(factory.indexOf("  build:"));
    expect(build.indexOf("Check that Ollama")).toBeLessThan(build.indexOf("actions/checkout"));
    expect(build).toContain("if: env.FACTORY_AGENT == 'ollama'");
  });
});

describe("the handoff prompt", () => {
  const handoff = readFileSync(new URL("../factory/stages/handoff.md", import.meta.url), "utf8");

  it("runs only after success, so it has no needs-more-detail or checks-failed wording", () => {
    expect(handoff).toMatch(/runs only after every earlier stage and every check passed/);
    expect(handoff).not.toMatch(/more detail|checks failed/i);
  });

  it("leaves the facts to the code and labels its own text as not checked", () => {
    expect(handoff).toMatch(/Summary written by the model \(not checked\)/);
  });

  it("never tells a person to write the acceptance test, which is the factory's own job", () => {
    expect(handoff).toMatch(/never tell anyone to create `test\/acceptance\/issue-N\.test\.ts`/i);
    expect(handoff).toMatch(/test writer creates that file/);
  });
});

describe("the write-tests prompt", () => {
  const prompt = readFileSync(new URL("../factory/stages/write-tests.md", import.meta.url), "utf8");
  const example = readFileSync(new URL("./acceptance/example.test.ts", import.meta.url), "utf8");

  it("shows the real example test, which compiles and passes (it is run with every test)", () => {
    expect(prompt).toContain(example.trim());
  });

  it("tells the model about the compile check and the import rules", () => {
    expect(prompt).toMatch(/\.ts` extension/);
    expect(prompt).toMatch(/compiles your file/);
  });
});
