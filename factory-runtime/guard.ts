import { execFile } from "node:child_process";
import { posix } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Letters, digits and . _ - / only, so a path can never carry shell syntax into a command line. */
const SAFE_PATH = /^[A-Za-z0-9_./-]+$/;

/**
 * Why an edit to `path` is refused, or null when it is allowed.
 * Allowed: any file under src/ or public/ (the chat page), and NEW files under test/ (never test/acceptance/).
 * Everything else (existing tests, snapshots, factory/, .github/, package.json, configs,
 * docs/, bakery-docs/, eval/ ...) is protected.
 */
export function refusePath(path: string, fileExists: boolean): string | null {
  if (!SAFE_PATH.test(path)) return "unsafe characters in the path";
  const clean = posix.normalize(path);
  if (clean !== path || clean.startsWith("../") || posix.isAbsolute(clean)) {
    return "path must be a clean relative path inside the repository";
  }
  const lower = clean.toLowerCase();
  if (lower.startsWith("test/acceptance/")) return "locked acceptance tests cannot be edited";
  if (clean.startsWith("src/") || clean.startsWith("public/")) return null;
  if (clean.startsWith("test/")) {
    return fileExists ? "existing test files are protected" : null;
  }
  return "protected path (only src/**, public/** and new files under test/ may change)";
}

export interface ChangedFile {
  /** "A" new, "M" modified, "D" deleted, "R" renamed or anything else unusual. */
  status: "A" | "M" | "D" | "R";
  path: string;
}

/** Violations in a final diff. An empty list means the diff stays inside the rules. */
export function checkDiff(changes: ChangedFile[]): string[] {
  const problems: string[] = [];
  for (const { status, path } of changes) {
    if (status === "D" || status === "R") {
      problems.push(`${path}: deleting or renaming files is not allowed`);
      continue;
    }
    const reason = refusePath(path, status === "M");
    if (reason) problems.push(`${path}: ${reason}`);
  }
  return problems;
}

/** Reads `git status` in `cwd` into ChangedFile entries (uncommitted changes against HEAD). */
export async function listChanges(cwd: string): Promise<ChangedFile[]> {
  const { stdout } = await run(
    "git",
    ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"],
    { cwd, maxBuffer: 16 * 1024 * 1024 },
  );
  const changes: ChangedFile[] = [];
  for (const entry of stdout.split("\0")) {
    if (entry.length < 4) continue;
    const code = entry.slice(0, 2);
    const path = entry.slice(3);
    // The worktree's node_modules is a link to the main checkout's, not a change.
    if (path === "node_modules" || path.startsWith("node_modules/")) continue;
    const status = code.includes("D") ? "D" : code === "??" || code.includes("A") ? "A" : "M";
    changes.push({ status, path });
  }
  return changes;
}

export async function guardWorktree(cwd: string): Promise<string[]> {
  return checkDiff(await listChanges(cwd));
}
