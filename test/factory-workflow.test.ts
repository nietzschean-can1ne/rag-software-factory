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

  it("checks on all three operating systems and runs the browser screenshots on pull requests", () => {
    const ci = workflow("ci.yml");
    expect(ci).toContain("os: [ubuntu-latest, windows-latest, macos-latest]");
    const browser = ci.slice(ci.indexOf("  browser:"), ci.indexOf("  screenshots-comment:"));
    expect(browser).not.toContain("if: false");
    expect(browser).toContain("{ os: ubuntu-latest, name: ubuntu }");
    expect(browser).toContain("{ os: windows-latest, name: windows }");
    expect(browser).toContain("{ os: macos-latest, name: macos }");
    const comment = ci.slice(ci.indexOf("  screenshots-comment:"), ci.indexOf("  gitleaks:"));
    expect(comment).not.toContain("false &&");
    expect(comment).toContain("github.event_name == 'pull_request'");
  });

  it("keeps the full checks in ci-full.yml, started only by hand", () => {
    const full = workflow("ci-full.yml");
    expect(full).toMatch(/\non:\n {2}workflow_dispatch:\n\npermissions:/);
    expect(full).toContain("os: [ubuntu-latest, windows-latest, macos-latest]");
    expect(full).toContain("{ os: windows-latest, name: windows }");
    expect(full).toContain("{ os: macos-latest, name: macos }");
    expect(full).not.toContain("if: false");
    expect(full).not.toContain("never get the key");
  });

  it("decides newly opened issues through trigger.ts and labels them factory in gate", () => {
    const factory = workflow("factory.yml");
    const gate = factory.slice(factory.indexOf("  gate:"), factory.indexOf("  build:"));
    expect(factory).toContain("types: [opened, labeled, edited]");
    expect(gate).toContain("run: node factory-runtime/trigger.ts");
    expect(gate).not.toContain("decide-new");
    expect(gate).not.toContain("github.event.action != 'opened'");
    expect(gate).toContain(
      "if: steps.decide.outputs.start == 'true' && github.event_name == 'issues' && github.event.action == 'opened'",
    );
    expect(gate).toContain('--add-label "factory"');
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

  it("normalizes FACTORY_AGENT and in Claude mode checks sign-in and refuses an API key", () => {
    const factory = workflow("factory.yml");
    expect(factory).toMatch(/FACTORY_AGENT: \$\{\{ vars\.FACTORY_AGENT \}\}/);
    const build = factory.slice(factory.indexOf("  build:"));
    const prepare = build.indexOf("Prepare the run and normalize FACTORY_AGENT");
    const check = build.indexOf("Check that Claude Code is installed and signed in");
    const checkout = build.indexOf("actions/checkout");
    expect(prepare).toBeGreaterThan(-1);
    expect(check).toBeGreaterThan(prepare);
    expect(check).toBeLessThan(checkout);
    expect(build).toContain("tr '[:upper:]' '[:lower:]'");
    expect(build).toContain("if: steps.prepare.outputs.agent == 'claude'");
    expect(build).toContain(
      "Claude Code is not installed / not signed in on this PC: run claude and sign in",
    );
    expect(build).toMatch(/\[ -n "\$\{ANTHROPIC_API_KEY:-\}" \]/);
  });

  it("checks Ollama and the model first, in Ollama mode, honoring OLLAMA_HOST", () => {
    const factory = workflow("factory.yml");
    expect(factory).toMatch(/OLLAMA_HOST:-http:\/\/localhost:11434/);
    expect(factory).not.toContain("http://localhost:11434/api/tags");
    expect(factory).toContain("qwen2.5-coder:14b");
    const build = factory.slice(factory.indexOf("  build:"));
    const prepare = build.indexOf("Prepare the run and normalize FACTORY_AGENT");
    const check = build.indexOf("Check that Ollama");
    expect(check).toBeGreaterThan(prepare);
    expect(check).toBeLessThan(build.indexOf("actions/checkout"));
    expect(build).toContain("if: steps.prepare.outputs.agent == 'ollama'");
  });

  it("prevents failed prechecks from reusing stale run files on a self-hosted runner", () => {
    const factory = workflow("factory.yml");
    const build = factory.slice(factory.indexOf("  build:"));
    expect(build).toMatch(/rm -rf "\.factory\/runs\/issue-\$\{ISSUE\}"/);
    expect(build).toContain("if: always() && steps.factory.outcome != 'skipped'");
    expect(build).toMatch(
      /if \[ "\$\{FACTORY_OUTCOME\}" != "skipped" \] && \[ -f "\$\{dir\}\/comment\.md" \]/,
    );
    expect(build).toMatch(
      /if \[ "\$\{FACTORY_OUTCOME\}" != "skipped" \] && \[ -f "\.factory\/runs\/issue-\$\{ISSUE\}\/result\.json" \]/,
    );
  });

  it("pushes without writing tokens to .git/config and reuses an existing open pull request", () => {
    const factory = workflow("factory.yml");
    const build = factory.slice(factory.indexOf("  build:"));
    expect(build).not.toContain("git remote set-url");
    expect(build).toMatch(
      /git push --force "https:\/\/x-access-token:\$\{GH_TOKEN\}@github\.com\/\$\{GITHUB_REPOSITORY\}\.git" "\$\{branch\}"/,
    );
    expect(build).toMatch(
      /gh pr list --head "\$\{branch\}" --state open --json url --jq '\.\[0\]\.url'/,
    );
    expect(build).toMatch(/gh pr edit "\$\{url\}"/);
    expect(build).toContain("gh pr create --draft");
  });

  it("strips carriage returns when reading labels and budgets enough job timeout for all stages", () => {
    const factory = workflow("factory.yml");
    const build = factory.slice(factory.indexOf("  build:"));
    expect(build).toMatch(
      /gh issue view "\$\{ISSUE\}" --json labels --jq '\.labels\[\]\.name' \| tr -d '\\r'/,
    );
    const timeoutMatch = build.match(/timeout-minutes:\s*(\d+)/);
    expect(timeoutMatch).not.toBeNull();
    expect(Number(timeoutMatch?.[1])).toBeGreaterThanOrEqual(120);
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
