import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyEdits, parseEdits } from "../factory/agent.ts";
import { checkDiff, guardWorktree, refusePath } from "../factory/guard.ts";
import { git, makeTempRepo } from "./helpers/tempRepo.ts";

const block = (path: string, search: string, replace: string) =>
  `${path}\n<<<<<<< SEARCH\n${search}\n=======\n${replace}\n>>>>>>> REPLACE`;

function sandbox(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "factory-edit-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

describe("parseEdits", () => {
  it("reads several blocks, trimming backticks around paths", () => {
    const edits = parseEdits(
      `${block("`src/a.ts`", "old", "new")}\n\n${block("src/b.ts", "x\ny", "z")}`,
    );
    expect(edits).toEqual([
      { path: "src/a.ts", search: "old", replace: "new" },
      { path: "src/b.ts", search: "x\ny", replace: "z" },
    ]);
  });

  it("reads a new file (empty SEARCH) and an empty replacement", () => {
    const edits = parseEdits(
      "src/new.ts\n<<<<<<< SEARCH\n=======\nexport const a = 1;\n>>>>>>> REPLACE\n\nsrc/a.ts\n<<<<<<< SEARCH\ngone\n=======\n>>>>>>> REPLACE",
    );
    expect(edits[0]).toEqual({ path: "src/new.ts", search: "", replace: "export const a = 1;" });
    expect(edits[1]).toEqual({ path: "src/a.ts", search: "gone", replace: "" });
  });

  it("throws when the answer has no blocks", () => {
    expect(() => parseEdits("Sure! Here is my idea.")).toThrow(/no SEARCH\/REPLACE/);
  });
});

describe("applyEdits", () => {
  it("replaces exact text and creates new files", () => {
    const root = sandbox({ "src/a.ts": "const a = 1;\nconst b = 2;\n" });
    const result = applyEdits(root, [
      { path: "src/a.ts", search: "const a = 1;", replace: "const a = 10;" },
      { path: "src/new.ts", search: "", replace: "export {};\n" },
      { path: "test/new.test.ts", search: "", replace: "// t\n" },
    ]);
    expect(result.refused).toEqual([]);
    expect(readFileSync(join(root, "src/a.ts"), "utf8")).toBe("const a = 10;\nconst b = 2;\n");
    expect(readFileSync(join(root, "src/new.ts"), "utf8")).toBe("export {};\n");
    expect(readFileSync(join(root, "test/new.test.ts"), "utf8")).toBe("// t\n");
  });

  it("matches multi-line SEARCH text in a CRLF file", () => {
    const root = sandbox({ "src/a.ts": "one\r\ntwo\r\nthree\r\n" });
    const result = applyEdits(root, [{ path: "src/a.ts", search: "one\ntwo", replace: "1\n2" }]);
    expect(result.refused).toEqual([]);
    expect(readFileSync(join(root, "src/a.ts"), "utf8")).toBe("1\r\n2\r\nthree\r\n");
  });

  it("refuses a SEARCH mismatch or ambiguity, and writes nothing", () => {
    const root = sandbox({ "src/a.ts": "x\nx\n", "src/b.ts": "keep\n" });
    const result = applyEdits(root, [
      { path: "src/b.ts", search: "keep", replace: "changed" },
      { path: "src/a.ts", search: "nope", replace: "y" },
      { path: "src/a.ts", search: "x", replace: "y" },
    ]);
    expect(result.applied).toEqual([]);
    expect(result.refused.map((r) => r.reason)).toEqual([
      "SEARCH text not found",
      "SEARCH text matches more than once",
    ]);
    expect(readFileSync(join(root, "src/b.ts"), "utf8")).toBe("keep\n");
  });

  it("refuses protected paths, writing nothing", () => {
    const root = sandbox({
      "src/a.ts": "a\n",
      "package.json": "{}\n",
      "test/old.test.ts": "old\n",
      "test/acceptance/issue-1.test.ts": "locked\n",
    });
    const attempts = [
      "package.json",
      "test/old.test.ts",
      "test/acceptance/issue-1.test.ts",
      "test/acceptance/new.test.ts",
      "factory/run.ts",
      ".github/workflows/ci.yml",
      "../outside.ts",
      "src/../package.json",
      "/etc/passwd",
      "src/a b.ts",
    ];
    for (const path of attempts) {
      const outcome = applyEdits(root, [
        { path: "src/a.ts", search: "a", replace: "b" },
        { path, search: "", replace: "x" },
      ]);
      expect(outcome.applied, path).toEqual([]);
      expect(
        outcome.refused.map((r) => r.path),
        path,
      ).toContain(path);
    }
    expect(readFileSync(join(root, "src/a.ts"), "utf8")).toBe("a\n");
    expect(readFileSync(join(root, "package.json"), "utf8")).toBe("{}\n");
  });
});

describe("guard", () => {
  it("allows src/** and new test files, refuses the rest", () => {
    expect(refusePath("src/x.ts", true)).toBeNull();
    expect(refusePath("test/new.test.ts", false)).toBeNull();
    expect(refusePath("test/new.test.ts", true)).toMatch(/protected/);
    expect(refusePath("test/acceptance/a.test.ts", false)).toMatch(/locked/);
    expect(refusePath("Test/Acceptance/a.test.ts", false)).toMatch(/locked/);
    for (const path of [
      "package.json",
      "package-lock.json",
      "tsconfig.json",
      "biome.json",
      "vitest.config.ts",
      "docs/a.md",
      "bakery-docs/menu.md",
      "eval/g.json",
      "factory/run.ts",
      ".github/x.yml",
      "src.ts",
    ]) {
      expect(refusePath(path, true), path).not.toBeNull();
    }
  });

  it("checks a diff: deletions and renames are violations", () => {
    expect(
      checkDiff([
        { status: "M", path: "src/a.ts" },
        { status: "A", path: "test/n.test.ts" },
      ]),
    ).toEqual([]);
    expect(checkDiff([{ status: "D", path: "src/a.ts" }])).toHaveLength(1);
    expect(checkDiff([{ status: "M", path: "test/old.test.ts" }])).toHaveLength(1);
    expect(checkDiff([{ status: "A", path: "docs/x.md" }])).toHaveLength(1);
  });

  it("reads a real git diff and flags a sneaky edit", async () => {
    const root = makeTempRepo({
      "src/a.ts": "a\n",
      "package.json": "{}\n",
      "test/acceptance/issue-1.test.ts": "locked\n",
    });
    writeFileSync(join(root, "src/a.ts"), "b\n");
    writeFileSync(join(root, "src/brand-new.ts"), "n\n");
    expect(await guardWorktree(root)).toEqual([]);

    writeFileSync(join(root, "package.json"), '{"x":1}\n');
    writeFileSync(join(root, "test/acceptance/issue-1.test.ts"), "unlocked\n");
    const problems = await guardWorktree(root);
    expect(problems.map((p) => p.split(":")[0]).sort()).toEqual([
      "package.json",
      "test/acceptance/issue-1.test.ts",
    ]);
    git(root, "checkout", "--", ".");
  });
});
