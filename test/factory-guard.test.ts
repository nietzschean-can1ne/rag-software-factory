import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkDiff, guardWorktree, refusePath } from "../factory-runtime/guard.ts";
import { git, makeTempRepo } from "./helpers/tempRepo.ts";

describe("guard", () => {
  it("allows src/** and new test files, refuses the rest", () => {
    expect(refusePath("src/x.ts", true)).toBeNull();
    expect(refusePath("public/index.html", true)).toBeNull();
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
      "factory-runtime/gates.ts",
      "factory-runtime/guard.ts",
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
