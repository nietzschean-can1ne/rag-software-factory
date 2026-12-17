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
  gatherCodeFacts,
} from "../factory-runtime/extensions/code-facts.ts";
import {
  specMatchesTicket,
  statusCodes,
} from "../factory-runtime/extensions/spec-matches-ticket.ts";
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
    const facts = gatherCodeFacts(project(), "Make the server answer questions");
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
});

describe("the spec must match the ticket", () => {
  const ctx = (spec: string, ticket: string) => ({ spec, ticketText: ticket }) as CheckContext;

  it("rejects a status code in the spec that the ticket never states", async () => {
    const result = await specMatchesTicket(
      ctx(
        "- Expected: 404 for an unknown id. Other methods return 405.",
        "A missing id gives 404.",
      ),
    );
    expect(result.ok).toBe(false);
    expect(result.output).toContain("405");
    expect(result.output).not.toContain("404,");
  });

  it("accepts codes the ticket states, a spec without codes, and an answer with no spec", async () => {
    expect((await specMatchesTicket(ctx("Returns status 200, or 404.", "200 and 404"))).ok).toBe(
      true,
    );
    expect((await specMatchesTicket(ctx("An error status with a short message.", ""))).ok).toBe(
      true,
    );
    expect((await specMatchesTicket(ctx("", "anything"))).ok).toBe(true);
    // Numbers that are not status codes (768 dimensions, 500 characters) are not read as codes.
    expect([...statusCodes("500-character windows, 768 numbers")]).toEqual([]);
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
  expect(chunkText("a")).toEqual(["a"]);
});
`,
    });
    expect(gatherCodeFacts(root, "x").pinned.map((p) => p.functionName)).toEqual(["chunkText"]);
  });
});
