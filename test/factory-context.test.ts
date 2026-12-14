import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { pickContext } from "../factory/context.ts";
import type { Ticket } from "../factory/ticket.ts";
import { makeTempRepo } from "./helpers/tempRepo.ts";

const ticket = (files: string[] = []) =>
  ({
    summary: "muffin discount coupon",
    usage: "",
    acceptance: "",
    acceptanceTest: "",
    files,
  }) as unknown as Ticket;

function repoWithStrays() {
  const root = makeTempRepo({
    "AGENTS.md": "agents",
    "src/tracked.ts": "muffin discount coupon",
  });
  const add = (path: string, content: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  add("src/untracked.ts", "muffin discount coupon");
  add("notes/local.md", "muffin discount coupon");
  add("node_modules/pkg/index.ts", "muffin discount coupon");
  add(".factory/leftover.ts", "muffin discount coupon");
  return root;
}

describe("pickContext only uses files git tracks", () => {
  it("never ranks untracked or gitignored files, but still picks tracked ones", () => {
    const paths = pickContext(repoWithStrays(), ticket(), 10_000).map((file) => file.path);
    expect(paths).toContain("src/tracked.ts");
    expect(paths).toContain("AGENTS.md");
    expect(paths).not.toContain("src/untracked.ts");
    expect(paths.some((p) => p.startsWith("node_modules/") || p.startsWith(".factory/"))).toBe(
      false,
    );
  });

  it("skips untracked and gitignored Files hints and reports each one", () => {
    const skipped: Array<[string, string]> = [];
    const files = ["notes/local.md", "node_modules/pkg/index.ts", "src/tracked.ts"];
    const paths = pickContext(repoWithStrays(), ticket(files), 10_000, (path, reason) =>
      skipped.push([path, reason]),
    ).map((file) => file.path);
    expect(paths).toContain("src/tracked.ts");
    expect(paths).not.toContain("notes/local.md");
    expect(paths).not.toContain("node_modules/pkg/index.ts");
    expect(skipped.map(([path]) => path)).toEqual(["notes/local.md", "node_modules/pkg/index.ts"]);
    expect(skipped[0]?.[1]).toMatch(/not tracked/);
  });

  it("skips an untracked AGENTS.md", () => {
    const root = makeTempRepo({ "src/a.ts": "muffin" });
    writeFileSync(join(root, "AGENTS.md"), "untracked");
    const skipped: string[] = [];
    const paths = pickContext(root, ticket(), 10_000, (path) => skipped.push(path)).map(
      (file) => file.path,
    );
    expect(paths).not.toContain("AGENTS.md");
    expect(skipped).toEqual(["AGENTS.md"]);
  });

  it("still refuses tracked .env files and paths outside the repository", () => {
    const root = makeTempRepo({ ".env.example": "x", "src/a.ts": "muffin" });
    const paths = pickContext(root, ticket([".env.example", "../outside.txt"]), 10_000).map(
      (file) => file.path,
    );
    expect(paths).not.toContain(".env.example");
    expect(paths).not.toContain("../outside.txt");
  });
});
