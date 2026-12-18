import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import type { CheckContext } from "../factory-runtime/checks.ts";
import {
  acceptanceMatchesSpec,
  assertedLiterals,
  literalsMissingFromSpec,
} from "../factory-runtime/extensions/acceptance-matches-spec.ts";
import {
  exportedFunctions,
  FACTS_CHAR_BUDGET,
  factsForPrompt,
  factsForReport,
  gatherCodeFacts,
  reportFactsOf,
} from "../factory-runtime/extensions/code-facts.ts";
import { specAim, specAimProblems } from "../factory-runtime/extensions/spec-aim.ts";
import { makeTempRepo } from "./helpers/tempRepo.ts";

const SERVER = `import { chunkText } from "./chunk.ts";
export function startServer(
  port: number,
  options: { quiet: boolean },
): Promise<void> {
  return Promise.resolve();
}
export const handleAsk = async (question: string) => chunkText(question);
function notExported() {}
`;
const CHUNK = `export function chunkText(text: string): string[] {
  return [text];
}
`;
const PINNING_TEST = `import { expect, it } from "vitest";
import { chunkText } from "../src/chunk.ts";
it("splits a short text into one chunk", () => {
  expect(chunkText("abc")).toEqual(["abc"]);
});
it("only checks the length", () => {
  expect(chunkText("abc").length).toBeGreaterThan(0);
});
`;

function project() {
  return makeTempRepo({
    "package.json": "{}\n",
    "src/server.ts": SERVER,
    "src/chunk.ts": CHUNK,
    "src/unrelated.ts": "export function quietHelper(): number {\n  return 1;\n}\n",
    "test/chunk.test.ts": PINNING_TEST,
    "test/acceptance/issue-1.test.ts":
      'it("x", () => { expect(chunkText("a")).toEqual(["a"]); });\n',
  });
}

describe("code facts (gathered by code, not by the model)", () => {
  it("lists the exported functions with their whole signatures and skips private ones", () => {
    const found = exportedFunctions(SERVER);
    expect(found.map((fn) => fn.name)).toEqual(["startServer", "handleAsk"]);
    expect(found[0]?.signature).toBe(
      "export function startServer(port: number, options: { quiet: boolean }): Promise<void>",
    );
    expect(found[1]?.signature).toBe("export const handleAsk = async (question: string)");
  });

  it("finds the test that checks a function's exact output, and not one that checks less", () => {
    const facts = gatherCodeFacts(project(), "Make chunkText keep short text whole");
    expect(facts.pinned).toEqual([
      {
        functionName: "chunkText",
        file: "src/chunk.ts",
        testFile: "test/chunk.test.ts",
        testName: "splits a short text into one chunk",
      },
    ]);
    const text = factsForPrompt(facts);
    expect(text).toContain(
      'Do not change the output of `chunkText` (src/chunk.ts): test test/chunk.test.ts "splits a short text into one chunk" checks its exact output.',
    );
  });

  it("gives the full content of the files the ticket points at, most relevant first", () => {
    const facts = gatherCodeFacts(project(), "The server should start on a port and handleAsk.");
    expect(facts.fullFiles[0]?.path).toBe("src/server.ts");
    expect(facts.fullFiles[0]?.content).toBe(SERVER);
    expect(facts.fullFiles.map((f) => f.path)).not.toContain("src/unrelated.ts");
    // Every source file is still in the signature map.
    expect(facts.files.map((f) => f.path)).toEqual([
      "src/chunk.ts",
      "src/server.ts",
      "src/unrelated.ts",
    ]);
  });

  it("falls back to signatures when the files do not fit the window", () => {
    const big = `export function huge(): string {\n${"  // padding\n".repeat(FACTS_CHAR_BUDGET / 10)}  return "x";\n}\n`;
    const root = makeTempRepo({ "package.json": "{}\n", "src/big.ts": big, "src/small.ts": CHUNK });
    const facts = gatherCodeFacts(root, "huge chunkText");
    expect(facts.fullFiles.map((f) => f.path)).toEqual(["src/small.ts"]);
    const text = factsForPrompt(facts);
    expect(text).toContain("export function huge(): string");
    expect(text.length).toBeLessThan(FACTS_CHAR_BUDGET + 3_000);
  });
});

describe("the acceptance test must match the spec", () => {
  const TEST = `expect(res.status).toBe(404);
expect(body.error).toBe("Source not found");
expect(res.headers.get("content-type")).toContain("application/json");
expect(body.source).toEqual("opening-hours.md");
expect(body).toEqual({ ok: true });
`;

  it("collects exact strings and status codes, but not content types or objects", () => {
    expect(assertedLiterals(TEST).sort()).toEqual(["404", "Source not found", "opening-hours.md"]);
  });

  it("passes when the ticket or the spec states each one, ignoring case and spacing", () => {
    const missing = literalsMissingFromSpec(
      TEST,
      "A missing id returns status 404. The source is opening-hours.md.",
      "Expected: error is  'source NOT found'.",
    );
    expect(missing).toEqual([]);
  });

  it("fails on a string the ticket and the spec never state", () => {
    expect(
      literalsMissingFromSpec(TEST, "Unknown id returns 404.", "source is opening-hours.md"),
    ).toEqual(["Source not found"]);
  });

  it("is a check that reads the test file and names what is invented", async () => {
    const root = makeTempRepo({ "package.json": "{}\n" });
    const path = join(root, "test/acceptance/issue-7.test.ts");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, TEST);
    const ctx = (spec: string) =>
      ({
        cwd: root,
        issueNumber: 7,
        ticketText: "returns 404 for opening-hours.md",
        spec,
      }) as CheckContext;
    const failed = await acceptanceMatchesSpec(ctx(""));
    expect(failed.ok).toBe(false);
    expect(failed.output).toContain('"Source not found"');
    expect(failed.output).not.toContain('"404"');
    expect((await acceptanceMatchesSpec(ctx('The error says "Source not found".'))).ok).toBe(true);
  });
  it("ignores HTTP 200, non-status numbers and negated assertions, and gives 2xx guidance for 201", async () => {
    const code = `expect(res.status).toBe(200);
expect(chunks.length).toBe(100);
expect(maxChars).toEqual(500);
expect(body.text).not.toContain("error");
expect(res.status).not.toBe(404);
expect(res.status).toBe(201);
`;
    expect(assertedLiterals(code)).toEqual(["201"]);
    const root = makeTempRepo({ "package.json": "{}\n" });
    const path = join(root, "test/acceptance/issue-9.test.ts");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, code);
    const failed = await acceptanceMatchesSpec({
      cwd: root,
      issueNumber: 9,
      ticketText: "Creating an item succeeds.",
      spec: "",
    } as CheckContext);
    expect(failed.ok).toBe(false);
    expect(failed.output).toContain("expect(res.status).toBeGreaterThanOrEqual(200);");
    expect(failed.output).toContain("expect(res.status).toBeLessThan(300);");
    expect(failed.output).not.toContain("toBeGreaterThanOrEqual(400)");
    expect(failed.output).not.toContain("Keep every other line");
  });
});

describe("a function that is only called in a test is not pinned", () => {
  it("pins only functions whose own call sits inside the exact check", () => {
    const root = makeTempRepo({
      "package.json": "{}\n",
      "src/chunk.ts": CHUNK,
      "src/other.ts": "export function other(): number {\n  return 1;\n}\n",
      "test/mixed.test.ts": `import { chunkText } from "../src/chunk.ts";
import { other } from "../src/other.ts";
it("calls both but pins one", () => {
  const made = other();
  expect(made).toBeGreaterThan(0);
  expect(chunkText("a;b")).toEqual(["a;b"]);
});
`,
      // Does not import src/chunk.ts: must not pin chunkText.
      "test/unrelated.test.ts": `it("calls local helper", () => {
  expect(chunkText("a")).toEqual(["a"]);
});
`,
      // Factory tests (including ollama-agent.test.ts) are ignored by pinnedTests itself.
      "test/ollama-agent.test.ts": `import { other } from "../src/other.ts";
it("factory test", () => {
  expect(other()).toBe(1);
});
`,
      // Semicolon-free statements must not bleed into the next expect.
      "test/no-semis.test.ts": `import { other } from "../src/other.ts";
it("no semicolons", () => {
  expect(other()).toBeGreaterThan(0)
  expect(1).toEqual(1)
});
`,
    });
    expect(gatherCodeFacts(root, "x").pinned).toEqual([
      {
        functionName: "chunkText",
        file: "src/chunk.ts",
        testFile: "test/mixed.test.ts",
        testName: "calls both but pins one",
      },
    ]);
  });
});

describe("the check names the exact replacement", () => {
  const TEST = `expect(res.status).toBe(405);
expect(body.error).toBe("Method not allowed");
`;
  const ctx = (ticket: string, spec: string) => {
    const root = makeTempRepo({ "package.json": "{}\n" });
    const path = join(root, "test/acceptance/issue-8.test.ts");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, TEST);
    return { cwd: root, issueNumber: 8, ticketText: ticket, spec } as CheckContext;
  };

  it("gives a line to copy for a status code and for a string when the issue states none", async () => {
    const result = await acceptanceMatchesSpec(ctx("Other methods get an error.", ""));
    expect(result.ok).toBe(false);
    expect(result.output).toContain("appear in neither the issue nor the spec");
    expect(result.output).toContain("expect(res.status).toBeGreaterThanOrEqual(400);");
    expect(result.output).toContain("expect(body.error).toBeDefined();");
  });

  it("lists the strings the issue or the spec does state", async () => {
    const result = await acceptanceMatchesSpec(
      ctx('The error says "Use GET." for a wrong method.', ""),
    );
    expect(result.output).toContain(
      'exactly one of the strings the issue or spec states: "Use GET."',
    );
  });
});

describe("facts are deduplicated and aimed at the ticket", () => {
  it("lists a pinned function once and leaves out files the ticket does not point at", () => {
    const root = makeTempRepo({
      "package.json": "{}\n",
      "src/config.ts": "export function loadSettings(): number {\n  return 1;\n}\n",
      "src/chunk.ts": CHUNK,
      "test/a.test.ts":
        'import { loadSettings } from "../src/config.ts";\nit("a", () => { expect(loadSettings()).toEqual(1); });\n',
      "test/b.test.ts":
        'import { loadSettings } from "../src/config.ts";\nit("b", () => { expect(loadSettings()).toEqual(1); });\n',
    });
    const facts = gatherCodeFacts(root, "Change how loadSettings reads the port");
    const text = factsForPrompt(facts);
    expect(text.match(/Do not change the output of `loadSettings`/g)).toHaveLength(1);
    expect(text).toContain('test/a.test.ts "a"; test/b.test.ts "b"');
    expect(text).toContain("export function loadSettings(): number");
    expect(text).not.toContain("export function chunkText");
    expect(text).toContain("- src/chunk.ts");
  });
});

describe("spec-aim looks for a badly aimed spec", () => {
  const facts = (extra: Partial<ReturnType<typeof gatherCodeFacts>> = {}) => ({
    files: [
      {
        path: "src/server.ts",
        functions: [{ name: "createAppServer", signature: "export function createAppServer()" }],
      },
      {
        path: "src/prompt.ts",
        functions: [{ name: "toSourceRefs", signature: "export function toSourceRefs()" }],
      },
      { path: "public/index.html", functions: [] },
    ],
    fullFiles: [],
    relevant: [],
    pinned: [
      {
        functionName: "toSourceRefs",
        file: "src/prompt.ts",
        testFile: "test/prompt.test.ts",
        testName: "rounds",
      },
    ],
    ...extra,
  });
  const good =
    "- Where to change it: src/server.ts, `createAppServer`\n- Where to change it: public/index.html, the sources list";

  it("accepts a spec with file and function, no pinned target, and every named surface", () => {
    expect(
      specAimProblems(good, "Make each source a link on the chat page, with a new route.", facts()),
    ).toEqual([]);
  });

  it("rejects a line with no file or function, and a pinned function", () => {
    const problems = specAimProblems(
      "- Where to change it: the function that handles requests\n- Where to change it: src/prompt.ts, `toSourceRefs`\n- Where to change it: src/server.ts",
      "x",
      facts(),
    );
    expect(problems[0]).toContain("names no file");
    expect(problems[1]).toContain("test/prompt.test.ts");
    expect(problems[2]).toContain("no function");
  });

  it("rejects a spec that leaves out the chat page the issue names", () => {
    const problems = specAimProblems(
      "- Where to change it: src/server.ts, `createAppServer`",
      "Each source becomes a link on the chat page.",
      facts(),
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("the chat page");
  });

  it("allows proposing a brand-new function in a TypeScript file", () => {
    const problems = specAimProblems(
      "- Where to change it: src/server.ts, add `handleHealth`\n- Where to change it: src/prompt.ts, new function `formatLink`",
      "Add a route.",
      facts(),
    );
    expect(problems).toEqual([]);
  });

  it("includes public/index.html from real gatherCodeFacts so spec-aim works on chat-page tickets", () => {
    const root = makeTempRepo({
      "package.json": "{}\n",
      "src/server.ts": "export function createAppServer(): void {}\n",
      "public/index.html": "<!doctype html><html><body><div id='sources'></div></body></html>\n",
    });
    const realFacts = gatherCodeFacts(root, "Make each source a clickable link on the chat page.");
    expect(realFacts.files).toContainEqual({ path: "public/index.html", functions: [] });
    expect(
      specAimProblems(
        "- Where to change it: public/index.html, the sources list",
        "Make each source a clickable link on the chat page.",
        realFacts,
      ),
    ).toEqual([]);
    expect(
      specAimProblems(
        "- Where to change it: src/server.ts, `createAppServer`",
        "Make each source a clickable link on the chat page.",
        realFacts,
      )[0],
    ).toContain("public/index.html");
    const report = factsForReport(reportFactsOf(realFacts), []);
    expect(report).toContain("- public/index.html");
    const emptyReport = factsForReport({ files: [], givenFiles: [], pinned: [] }, []);
    expect(emptyReport).not.toContain("</summary>\n\n\n");
  });

  it("flags an empty spec after ready without including model repair wrappers in specAim output", async () => {
    const failed = await specAim({
      cwd: ".",
      issueNumber: 1,
      stageOutput: "ready\n",
      spec: "",
      ticketText: "Add a route.",
      facts: facts(),
      runCommand: async () => ({ ok: true, exitCode: 0, output: "" }),
    });
    expect(failed.ok).toBe(false);
    expect(failed.output).toContain("no spec");
    expect(failed.output).not.toContain("Write the whole answer again");
  });
});
