import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import type { Ticket } from "./ticket.ts";

export interface ContextFile {
  path: string;
  content: string;
}

const approxTokens = (text: string) => Math.ceil(text.length / 4);

/** The files git tracks in `root`. Only these may reach the model: untracked and gitignored files never do. */
function listTracked(root: string): Set<string> {
  const out = execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return new Set(out.split("\0").filter(Boolean));
}

const isSource = (path: string) =>
  (path.startsWith("src/") || path.startsWith("test/")) &&
  (path.endsWith(".ts") || path.endsWith(".html"));

/**
 * Picks the repository files the model gets to see, within a token budget:
 * AGENTS.md first, then the ticket's file hints, then source files ranked by how many
 * words they share with the ticket. Files that do not fit are skipped. Only files git tracks
 * are considered; a candidate that is refused is reported through `onSkip`.
 */
export function pickContext(
  root: string,
  ticket: Ticket,
  budgetTokens: number,
  onSkip: (path: string, reason: string) => void = () => {},
): ContextFile[] {
  const tracked = listTracked(root);
  const words = new Set(
    `${ticket.summary} ${ticket.usage} ${ticket.acceptance} ${ticket.acceptanceTest}`
      .toLowerCase()
      .match(/[a-z]{4,}/g),
  );
  const hinted = ticket.files.map((file) => file.replace(/\\/g, "/"));
  const ranked = [...tracked]
    .filter(
      (path) => isSource(path) && !path.startsWith("test/acceptance/") && !hinted.includes(path),
    )
    .map((path) => {
      let text = "";
      try {
        text = readFileSync(join(root, path), "utf8").toLowerCase();
      } catch {} // tracked but deleted in the worktree
      let score = 0;
      for (const word of words) if (text.includes(word)) score++;
      return { path, score };
    })
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
    .map((item) => item.path);

  const picked: ContextFile[] = [];
  let used = 0;
  for (const path of ["AGENTS.md", ...hinted, ...ranked]) {
    if (picked.some((file) => file.path === path)) continue;
    if (!tracked.has(path)) {
      // A path that does not exist at all was always ignored quietly; only report real files.
      if (existsSync(resolve(root, path))) onSkip(path, "not tracked by git");
      continue;
    }
    const full = resolve(root, path);
    const name = path.split("/").pop() ?? "";
    // Hints come from an issue, so keep them inside the repository and away from secret files.
    if (!full.startsWith(resolve(root) + sep) || name.startsWith(".env")) {
      onSkip(path, "outside the repository or a secret file");
      continue;
    }
    let content: string;
    try {
      if (!statSync(full).isFile()) continue;
      content = readFileSync(full, "utf8");
    } catch {
      continue;
    }
    const cost = approxTokens(content);
    if (used + cost > budgetTokens) continue;
    picked.push({ path, content });
    used += cost;
  }
  return picked;
}
