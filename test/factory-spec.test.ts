import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadFactoryTree } from "../factory-runtime/spec.ts";

const FACTORY_ROOT = new URL("../factory/", import.meta.url).pathname.replace(
  /^\/([A-Za-z]:)/,
  "$1",
);

/** The smallest valid Factory tree; each test changes one thing in it. */
const MINIMAL: Record<string, string> = {
  "factory.yaml": `schemaVersion: "0.2.0"
name: demo
repositories:
  - owner: someone
    name: something
codeForges: [github]
workerDefaults:
  model: some-model
  runner: linux
blueprint:
  worker: foreman
  start:
    to: build
  stages:
    build:
      worker: builder
      prompt: { file: stages/build.md }
      to: end
`,
  "stages/build.md": "Build it.\n",
  "workers/foreman/worker.md": "---\nworkerRole: foreman\n---\nCoordinate.\n",
  "workers/builder/worker.md": "---\ndescription: Builds.\n---\nBuild.\n",
  "runners/linux.yaml": "platform:\n  os: linux\n  linux:\n    dockerImage: node:26\n",
  "automations/intake/automation.md":
    "---\ntriggers:\n  - provider: github\n    event: issue_labeled\n---\nGo.\n",
};

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function problemsFor(changes: Record<string, string | null>): string[] {
  const root = mkdtempSync(join(tmpdir(), "factory-spec-"));
  roots.push(root);
  const files = { ...MINIMAL, ...changes };
  for (const [path, content] of Object.entries(files)) {
    if (content === null) continue;
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return loadFactoryTree(root).problems;
}

describe("the factory/ definition", () => {
  it("is a valid Open Factory Spec 0.2.0 tree", () => {
    const { tree, problems } = loadFactoryTree(FACTORY_ROOT);
    expect(problems).toEqual([]);
    expect([...tree.workers.keys()]).toEqual(["foreman", "implementer", "test-writer"]);
    expect([...tree.automations.keys()]).toEqual(["intake"]);
    expect([...tree.runners.keys()]).toEqual(["linux"]);
  });

  it("tells the test writer never to write a test that passes just to avoid writing a good one", () => {
    const { tree } = loadFactoryTree(FACTORY_ROOT);
    expect(tree.workers.get("test-writer")?.body).toContain(
      "Never write a test that passes in order to avoid writing a good test.",
    );
  });

  it("names secrets only, never their values", () => {
    const { tree } = loadFactoryTree(FACTORY_ROOT);
    expect(tree.factory.secrets).toEqual(["GEMINI_API_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY"]);
  });
});

describe("loadFactoryTree", () => {
  it("accepts the minimal tree", () => {
    expect(problemsFor({})).toEqual([]);
  });

  it("checks files against the spec's JSON Schemas", () => {
    expect(problemsFor({ "factory.yaml": `${MINIMAL["factory.yaml"]}colour: blue\n` })).toEqual([
      'factory.yaml: (top level) must NOT have additional properties ("colour")',
    ]);
    expect(problemsFor({ "runners/linux.yaml": "platform:\n  os: linux\n" })).toEqual([
      "runners/linux.yaml: /platform must have required property 'linux' (\"linux\")",
    ]);
  });

  it("allows x- extension fields", () => {
    const withExtension = MINIMAL["factory.yaml"]?.replace(
      "      to: end",
      "      x-checks: [verify]\n      to: end",
    );
    expect(problemsFor({ "factory.yaml": withExtension ?? "" })).toEqual([]);
  });

  it("rejects duplicate YAML keys", () => {
    const problems = problemsFor({ "factory.yaml": `${MINIMAL["factory.yaml"]}name: again\n` });
    expect(problems[0]).toMatch(/^factory\.yaml: Map keys must be unique/);
  });

  it("requires exactly one foreman", () => {
    expect(
      problemsFor({ "workers/builder/worker.md": "---\nworkerRole: foreman\n---\nB.\n" }),
    ).toContain(
      'workers/: exactly one worker must have "workerRole: foreman", found 2 (builder, foreman)',
    );
  });

  it("requires frontmatter in worker files", () => {
    expect(problemsFor({ "workers/builder/worker.md": "Build.\n" })).toEqual([
      'workers/builder/worker.md: must start with a "---" line and have a matching closing "---" line',
    ]);
  });

  it("checks that blueprint stages point at real workers, prompt files and stages", () => {
    const blueprint = MINIMAL["factory.yaml"] ?? "";
    expect(problemsFor({ "workers/builder/worker.md": null })).toContain(
      'factory.yaml: blueprint stage "build" uses worker "builder", but workers/builder/worker.md does not exist',
    );
    expect(problemsFor({ "stages/build.md": null })).toContain(
      'factory.yaml: blueprint stage "build": prompt file "stages/build.md" does not exist',
    );
    expect(
      problemsFor({ "factory.yaml": blueprint.replace("stages/build.md", "../secret.md") }),
    ).toContain(
      'factory.yaml: blueprint stage "build": prompt file "../secret.md" must be a path inside the factory folder',
    );
    expect(problemsFor({ "factory.yaml": blueprint.replace("to: end", "to: build") })).toContain(
      'factory.yaml: blueprint root scope: "end" cannot be reached from "start"',
    );
  });

  it("checks runner references", () => {
    expect(problemsFor({ "runners/linux.yaml": null })).toContain(
      'factory.yaml: runner "linux" does not exist (expected runners/linux.yaml)',
    );
  });

  it("checks automations", () => {
    const automation = (extra: string) =>
      `---\nstage: ${extra}\ntriggers:\n  - provider: github\n    event: issue_labeled\n---\nGo.\n`;
    expect(problemsFor({ "automations/intake/automation.md": automation("deploy") })).toContain(
      'automations/intake/automation.md: stage "deploy" does not exist',
    );
    expect(
      problemsFor({ "automations/intake/automation.md": automation("build\nmodel: other") }),
    ).toContain('automations/intake/automation.md: "model" is not allowed with "stage"');
  });

  it("forbids spawnableBy when there is a blueprint", () => {
    expect(
      problemsFor({ "workers/builder/worker.md": "---\nspawnableBy: [foreman]\n---\nB.\n" }),
    ).toContain(
      'workers/builder/worker.md: "spawnableBy" is not allowed when factory.yaml has a blueprint',
    );
  });
});
