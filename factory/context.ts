import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import type { Ticket } from "./ticket.ts";

export interface ContextFile {
  path: string;
  content: string;
}

const approxTokens = (text: string) => Math.ceil(text.length / 4);

function listSource(root: string, dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...listSource(root, path));
    else if (entry.name.endsWith(".ts") || entry.name.endsWith(".html")) out.push(path);
  }
  return out;
}

/**
 * Picks the repository files the model gets to see, within a token budget:
 * AGENTS.md first, then the ticket's file hints, then source files ranked by how many
 * words they share with the ticket. Files that do not fit are skipped.
 */
export function pickContext(root: string, ticket: Ticket, budgetTokens: number): ContextFile[] {
  const words = new Set(
    `${ticket.summary} ${ticket.usage} ${ticket.acceptance} ${ticket.acceptanceTest}`
      .toLowerCase()
      .match(/[a-z]{4,}/g),
  );
  const hinted = ticket.files.map((file) => file.replace(/\\/g, "/"));
  const ranked = [...listSource(root, "src"), ...listSource(root, "test")]
    .filter((path) => !path.startsWith("test/acceptance/") && !hinted.includes(path))
    .map((path) => {
      const text = readFileSync(join(root, path), "utf8").toLowerCase();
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
    const full = resolve(root, path);
    const name = path.split("/").pop() ?? "";
    // Hints come from an issue, so keep them inside the repository and away from secret files.
    if (!full.startsWith(resolve(root) + sep) || name.startsWith(".env")) continue;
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
