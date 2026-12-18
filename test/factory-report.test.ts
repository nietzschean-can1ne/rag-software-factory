import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { branchProblems } from "../factory-runtime/checks.ts";
import type { ReportFacts } from "../factory-runtime/extensions/code-facts.ts";
import {
  crashResult,
  inGitHubActions,
  issueComment,
  pullRequestBody,
  sandboxAllowed,
  statusLabel,
  writeReports,
} from "../factory-runtime/report.ts";
import type { RunResult, RunStatus } from "../factory-runtime/run.ts";
import { git, makeTempRepo } from "./helpers/tempRepo.ts";

function result(
  status: RunStatus,
  handoff?: string,
  eventsFile = ".factory/runs/issue-7/events.jsonl",
): RunResult {
  const stages = handoff
    ? [
        {
          stage: "handoff",
          worker: "foreman",
          harness: "gemini",
          attempts: 1,
          output: handoff,
          checks: [],
          outcome: "passed" as const,
          thrownAway: [],
          durationMs: 1,
          usage: null,
        },
      ]
    : [];
  return { status, message: `message for ${status}`, issue: 7, stages, eventsFile };
}

describe("GitHub Actions detection", () => {
  it("recognises a GitHub Actions job", () => {
    expect(inGitHubActions({ GITHUB_ACTIONS: "true" })).toBe(true);
    expect(inGitHubActions({})).toBe(false);
    expect(inGitHubActions({ GITHUB_ACTIONS: "false" })).toBe(false);
  });

  it("needs --unsandboxed on a personal computer but not inside GitHub Actions", () => {
    expect(sandboxAllowed(["node", "run.ts", "7"], {})).toBe(false);
    expect(sandboxAllowed(["node", "run.ts", "7", "--unsandboxed"], {})).toBe(true);
    expect(sandboxAllowed(["node", "run.ts", "7"], { GITHUB_ACTIONS: "true" })).toBe(true);
  });
});

describe("crash report", () => {
  it("turns an unexpected error into a failed result with the reason in the comment", () => {
    const crashed = crashResult(22, "/repo", "Command failed: git add\nignored paths");
    expect(crashed.status).toBe("stage-failed");
    expect(statusLabel(crashed.status)).toBe("factory: failed");
    expect(crashed.eventsFile).toMatch(/issue-22[\\/]events\.jsonl$/);
    expect(issueComment(crashed)).toContain("Command failed: git add");
  });
});

describe("issue comment", () => {
  it("uses the handoff report, which lists what a hand-back is missing", () => {
    const comment = issueComment(result("not-built", "- What should the page show?"));
    expect(comment).toContain("**Result:** message for not-built");
    expect(comment).toContain("- What should the page show?");
  });

  it("falls back to the plain reason when no handoff report exists", () => {
    const comment = issueComment(result("checks-failed"));
    expect(comment).toContain("**Result:** message for checks-failed");
    expect(comment).toContain("message for checks-failed");
    expect(issueComment(result("stage-failed"))).toContain("message for stage-failed");
  });
});

/** A run like real run 49804419691 on issue 22: verify failed, the model still wrote a cheerful handoff. */
function failedRun(): RunResult {
  const model = "I have successfully implemented the issue and opened a draft pull request.";
  return {
    status: "checks-failed",
    message: "Checks failed at implement.",
    issue: 22,
    stages: [
      {
        stage: "implement",
        worker: "implementer",
        harness: "ollama",
        model: "qwen2.5-coder:14b",
        attempts: 2,
        outcome: "checks-failed",
        thrownAway: ["src/server.ts", "src/answer.ts"],
        output: "changed things",
        durationMs: 192_000,
        usage: { input: 5_000, output: 300 },
        checks: [
          { name: "files-changed", ok: true, durationMs: 5, output: "" },
          { name: "protected-paths", ok: true, durationMs: 5, output: "" },
          {
            name: "verify",
            ok: false,
            durationMs: 9_000,
            output: `${"noise line\n".repeat(40)}src/server.ts(12,3): error TS2304: Cannot find name 'health'.`,
          },
        ],
      },
      {
        stage: "handoff",
        worker: "foreman",
        harness: "ollama",
        model: "qwen2.5-coder:14b",
        attempts: 1,
        outcome: "passed",
        thrownAway: [],
        output: model,
        durationMs: 8_000,
        usage: null,
        checks: [],
      },
    ],
    changedFiles: ["test/acceptance/issue-22.test.ts"],
    eventsFile: ".factory/runs/issue-22/events.jsonl",
  };
}

describe("issue comment built from facts", () => {
  it("shows the result and the path as separate lines, not as one sentence that reads as all failed", () => {
    const comment = issueComment(failedRun());
    expect(comment).toContain("**Result:** Checks failed at implement.");
    expect(comment).toContain("**Path:** implement → handoff");
    expect(comment).not.toContain("Checks failed: ");
  });

  it("lists the files a failed stage wrote and the factory threw away, apart from the kept files", () => {
    const comment = issueComment(failedRun());
    expect(comment).toContain("**Thrown away (implement failed):** src/server.ts, src/answer.ts");
    expect(comment).toContain("**Changed files**");
    const keptSection = comment.slice(comment.indexOf("**Changed files**"));
    expect(keptSection.split("**Thrown away")[0]).not.toContain("src/server.ts");
  });

  it("says nothing about thrown-away files when every stage passed", () => {
    const run = { ...failedRun(), status: "finished" as const };
    for (const record of run.stages) record.thrownAway = [];
    expect(issueComment(run)).not.toContain("Thrown away");
  });

  it("for a failed run shows the stage table, the failed check with its last lines, and no pull request", () => {
    const comment = issueComment(failedRun());
    expect(comment).toContain("| implement | qwen2.5-coder:14b | 3 min 12 s | 5,000 | 300 |");
    expect(comment).toContain("| handoff | qwen2.5-coder:14b | 8 s | unknown | unknown |");
    expect(comment).toContain("files-changed passed");
    expect(comment).toContain("protected-paths passed");
    expect(comment).toContain("verify **failed**");
    expect(comment).toContain("error TS2304: Cannot find name 'health'.");
    // Only the last lines of the error are shown.
    expect(comment.match(/noise line/g)?.length).toBeLessThanOrEqual(15);
    expect(comment).toContain("- test/acceptance/issue-22.test.ts");
    expect(comment).toContain("No pull request was opened.");
  });

  it("puts the model's text after the facts, under a heading that says it is not checked", () => {
    const comment = issueComment(failedRun());
    const heading = comment.indexOf("Summary written by the model (not checked)");
    expect(heading).toBeGreaterThan(comment.indexOf("verify **failed**"));
    expect(comment.indexOf("successfully implemented")).toBeGreaterThan(heading);
  });

  it("for a passed run lists the checks and files and does not claim there is no pull request", () => {
    const run = failedRun();
    run.status = "finished";
    const [implement] = run.stages;
    if (implement) implement.checks = [{ name: "verify", ok: true, durationMs: 9_000, output: "" }];
    const comment = issueComment(run);
    expect(comment).toContain(`**Result:** ${run.message}`);
    expect(comment).toContain("verify passed");
    expect(comment).not.toContain("failed**");
    expect(comment).not.toContain("No pull request was opened.");
    // The pull request link comes only from the workflow, once the pull request really exists.
    expect(comment).not.toMatch(/github\.com/);
  });

  it("keeps the model's text out of the facts when the handoff stage did not run", () => {
    const run = failedRun();
    run.stages.pop();
    expect(issueComment(run)).not.toContain("Summary written by the model");
  });

  it("uses a longer fence when failed check output contains triple backticks", () => {
    const run = failedRun();
    const [implement] = run.stages;
    if (implement) {
      implement.checks = [
        {
          name: "verify",
          ok: false,
          durationMs: 10,
          output: "bad block:\n```ts\nconst x = 1;\n```",
        },
      ];
    }
    const comment = issueComment(run);
    expect(comment).toContain("  ````text\n");
    expect(comment).toContain("\n  ````\n");
  });

  it("shows soft-failed spec-aim notes once without failing the PR description or breaking heading levels", () => {
    const run: RunResult = {
      status: "finished",
      message: "Every stage finished and every check passed.",
      issue: 9,
      stages: [
        {
          stage: "triage",
          worker: "foreman",
          harness: "claude-code claude-opus-5-5",
          model: "claude-opus-5-5",
          attempts: 2,
          outcome: "passed",
          thrownAway: [],
          output: "ready\n## Spec\n### Behavior 1\n- Where to change it: unknown",
          spec: "## Spec\n### Behavior 1\n- Where to change it: unknown",
          specNotes: ['- "Where to change it: unknown" names no file.'],
          durationMs: 1_000,
          usage: null,
          checks: [
            { name: "token-budget", ok: true, durationMs: 1, output: "" },
            {
              name: "spec-aim",
              ok: false,
              durationMs: 1,
              output: '- "Where to change it: unknown" names no file.',
            },
          ],
        },
      ],
      eventsFile: ".factory/runs/issue-9/events.jsonl",
    };
    const comment = issueComment(run);
    expect(comment).toContain("- triage: spec-aim noted (run continued)");
    expect(comment).not.toContain("spec-aim **failed**");
    expect(comment.match(/names no file/g)).toHaveLength(1);
    expect(comment).not.toContain("Write the whole answer again");
    // Headings inside the model's spec are demoted below ### Spec written by the model.
    expect(comment).toContain("#### Spec\n##### Behavior 1");
    expect(comment).not.toContain("\n## Spec\n");

    const pr = pullRequestBody(run);
    expect(pr).toContain("- triage: spec-aim noted (run continued)");
    expect(pr).not.toContain("**failed**");
  });
});

describe("issue comment: one result line", () => {
  it("says the result once, under a first line that only names the run", () => {
    const comment = issueComment(result("finished", "Added it."));
    expect(comment.split("\n")[0]).toBe("**Factory run for #7**");
    expect(comment).toContain("**Result:** message for finished");
    expect(comment).not.toContain("The factory built this and every check passed.");
  });
});

describe("issue comment: API price total", () => {
  const priced = (stage: string, apiPriceUsd?: number) => ({
    ...(result("finished", "x").stages[0] as RunResult["stages"][number]),
    stage,
    harness: "claude-code",
    ...(apiPriceUsd === undefined ? {} : { apiPriceUsd }),
  });

  it("adds each stage's price once and skips a stage that reported none", () => {
    const run = result("finished");
    run.stages = [priced("triage", 0.15), priced("write-tests", 1.42), priced("handoff")];
    const comment = issueComment(run);
    expect(comment).toContain("| triage | default | 0 s | unknown | unknown | unknown | $0.15 |");
    expect(comment).toContain(
      "| handoff | default | 0 s | unknown | unknown | unknown | unknown |",
    );
    expect(comment).toContain("API price total: $1.57.");
  });
});

describe("issue comment: code facts", () => {
  const facts: ReportFacts = {
    files: [
      {
        path: "src/prompt.ts",
        functions: [{ name: "buildPrompt", signature: "export function buildPrompt()" }],
      },
      {
        path: "src/server.ts",
        functions: [{ name: "createAppServer", signature: "export function createAppServer()" }],
      },
      {
        path: "src/chunk.ts",
        functions: [{ name: "chunkText", signature: "export function chunkText()" }],
      },
      {
        path: "src/store.ts",
        functions: [{ name: "searchChunks", signature: "export function searchChunks()" }],
      },
    ],
    givenFiles: ["src/server.ts", "src/prompt.ts"],
    pinned: [
      {
        functionName: "buildPrompt",
        file: "src/prompt.ts",
        testFile: "test/prompt.test.ts",
        testName: "numbers the context",
      },
      {
        functionName: "buildPrompt",
        file: "src/prompt.ts",
        testFile: "test/other.test.ts",
        testName: "ends with the question",
      },
      {
        functionName: "createAppServer",
        file: "src/server.ts",
        testFile: "test/factory-code-facts.test.ts",
        testName: "tests the factory only",
      },
      {
        functionName: "chunkText",
        file: "src/chunk.ts",
        testFile: "test/chunk.test.ts",
        testName: "not about this issue",
      },
    ],
  };
  const comment = (changed: string[]) => {
    const run = result("finished");
    run.stages = [
      { ...(result("finished", "x").stages[0] as RunResult["stages"][number]), codeFacts: facts },
    ];
    run.changedFiles = changed;
    return issueComment(run);
  };

  it("lists only the files given to the spec stage and the files the stages changed", () => {
    const text = comment(["src/store.ts", "test/acceptance/issue-7.test.ts"]);
    for (const shown of ["src/server.ts", "src/prompt.ts", "src/store.ts"]) {
      expect(text).toContain(`- ${shown}\n`);
    }
    expect(text).not.toContain("- src/chunk.ts");
    expect(text).not.toContain("chunkText");
  });

  it("shows each function once with all its tests, and leaves out factory-only tests", () => {
    const text = comment([]);
    expect(text.match(/Do not change the output of `buildPrompt`/g)).toHaveLength(1);
    expect(text).toContain(
      'Do not change the output of `buildPrompt` (src/prompt.ts): tests test/prompt.test.ts "numbers the context"; test/other.test.ts "ends with the question" check its exact output.',
    );
    expect(text).not.toContain("createAppServer` (");
    expect(text).not.toContain("test/factory-code-facts.test.ts");
  });
});

describe("pull request body", () => {
  it("starts with Closes #N, says it is a draft, and carries the report", () => {
    const body = pullRequestBody(result("finished", "Added /api/health."));
    expect(body.startsWith("Closes #7\n")).toBe(true);
    expect(body).toContain("draft");
    expect(body).toContain("Summary written by the model (not checked)");
    expect(body).toContain("Added /api/health.");
  });
});

describe("writeReports", () => {
  it("writes a pull request file only for a finished run", () => {
    const repo = makeTempRepo({ "package.json": "{}\n" });
    const file = join(repo, ".factory/runs/issue-7/events.jsonl");
    writeReports(result("not-built", "- more detail please", file));
    const dir = join(repo, ".factory/runs/issue-7");
    expect(readFileSync(join(dir, "comment.md"), "utf8")).toContain("more detail please");
    expect(() => readFileSync(join(dir, "pull-request.md"))).toThrow();

    writeReports(result("finished", "Done.", file));
    expect(readFileSync(join(dir, "pull-request.md"), "utf8")).toContain("Closes #7");
  });
});

describe("branchProblems", () => {
  const lockedTest = "test/acceptance/issue-7.test.ts";

  function branch(files: Record<string, string>, remove: string[] = []) {
    const repo = makeTempRepo({
      "src/a.ts": "a\n",
      "test/old.test.ts": "old\n",
      "package.json": "{}\n",
    });
    const base = git(repo, "rev-parse", "HEAD").trim();
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), text);
    }
    for (const path of remove) rmSync(join(repo, path));
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "stage");
    return { repo, base, lock: git(repo, "rev-parse", "HEAD").trim() };
  }

  it("allows src changes, new tests and the locked acceptance test", async () => {
    const { repo, base, lock } = branch({
      "src/a.ts": "b\n",
      "test/new.test.ts": "n\n",
      [lockedTest]: "t\n",
    });
    expect(await branchProblems(repo, base, 7, lock)).toEqual([]);
  });

  it("names workflow, config, existing-test and deleted files", async () => {
    const { repo, base, lock } = branch(
      {
        ".github/workflows/ci.yml": "x\n",
        "package.json": '{"a":1}\n',
        "test/old.test.ts": "new\n",
      },
      ["src/a.ts"],
    );
    const problems = (await branchProblems(repo, base, 7, lock)).join("\n");
    for (const path of [
      ".github/workflows/ci.yml",
      "package.json",
      "test/old.test.ts",
      "src/a.ts",
    ]) {
      expect(problems).toContain(path);
    }
  });

  it("refuses an acceptance test changed after it was locked", async () => {
    const { repo, base, lock } = branch({ [lockedTest]: "t\n" });
    writeFileSync(join(repo, lockedTest), "changed\n");
    git(repo, "commit", "-q", "-am", "later stage");
    expect((await branchProblems(repo, base, 7, lock)).join()).toContain(
      "not the locked acceptance test",
    );
  });

  it("refuses a locked acceptance test that was deleted in a later stage", async () => {
    const { repo, base, lock } = branch({ [lockedTest]: "t\n" });
    rmSync(join(repo, lockedTest));
    git(repo, "commit", "-q", "-am", "deleted test");
    expect((await branchProblems(repo, base, 7, lock)).join()).toContain(
      "not the locked acceptance test",
    );
  });
});
