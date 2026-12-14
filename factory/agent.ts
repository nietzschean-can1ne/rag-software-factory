import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { ContextFile } from "./context.ts";
import { refusePath } from "./guard.ts";
import { type ChatMessage, type ChatReply, chat, type FactorySettings } from "./llm.ts";
import type { Ticket } from "./ticket.ts";

export const EditSchema = z.object({
  path: z.string().min(1),
  search: z.string(),
  replace: z.string(),
});
export type Edit = z.infer<typeof EditSchema>;

const MAX_EDITS = 20;

/** Reads SEARCH/REPLACE blocks out of the model's answer. Throws when there are none. */
export function parseEdits(reply: string): Edit[] {
  const block =
    /^([^\r\n]+)\r?\n<{7} SEARCH\r?\n([\s\S]*?)\r?\n?={7}\r?\n([\s\S]*?)\r?\n?>{7} REPLACE[ \t]*$/gm;
  const edits = [...reply.matchAll(block)].map((match) =>
    EditSchema.parse({
      path: (match[1] ?? "").trim().replace(/^`+|`+$/g, ""),
      search: match[2],
      replace: match[3],
    }),
  );
  if (edits.length === 0) throw new Error("The model's answer contains no SEARCH/REPLACE blocks.");
  return z.array(EditSchema).max(MAX_EDITS).parse(edits);
}

export interface ApplyResult {
  applied: string[];
  refused: { path: string; reason: string }[];
}

/**
 * Applies edits to files under `root`. All or nothing: if any edit is refused (protected path)
 * or does not match, nothing is written and every problem is reported.
 */
export function applyEdits(root: string, edits: Edit[]): ApplyResult {
  const files = new Map<string, string>();
  const refused: ApplyResult["refused"] = [];
  for (const edit of edits) {
    const reason = refusePath(edit.path, existsSync(join(root, edit.path)));
    if (reason) {
      refused.push({ path: edit.path, reason });
      continue;
    }
    const full = join(root, edit.path);
    const current = files.get(edit.path) ?? (existsSync(full) ? readFileSync(full, "utf8") : null);
    if (edit.search === "") {
      if (current !== null) {
        refused.push({
          path: edit.path,
          reason: "file already exists; use SEARCH text to change it",
        });
        continue;
      }
      files.set(edit.path, edit.replace);
      continue;
    }
    if (current === null) {
      refused.push({ path: edit.path, reason: "file does not exist" });
      continue;
    }
    // Match the file's own line endings (a Windows checkout may use CRLF).
    const eol = (text: string) =>
      current.includes("\r\n") ? text.replace(/\r?\n/g, "\r\n") : text;
    const search = eol(edit.search);
    const first = current.indexOf(search);
    if (first === -1 || current.indexOf(search, first + 1) !== -1) {
      refused.push({
        path: edit.path,
        reason: first === -1 ? "SEARCH text not found" : "SEARCH text matches more than once",
      });
      continue;
    }
    files.set(
      edit.path,
      current.slice(0, first) + eol(edit.replace) + current.slice(first + search.length),
    );
  }
  if (refused.length > 0) return { applied: [], refused };
  for (const [path, content] of files) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return { applied: [...files.keys()], refused };
}

export function buildMessages(
  systemPrompt: string,
  ticket: Ticket,
  context: ContextFile[],
): ChatMessage[] {
  const parts = [
    `# Ticket #${ticket.number}: ${ticket.title}`,
    `## Summary\n${ticket.summary}`,
    `## Usage example\n${ticket.usage}`,
    `## Acceptance criteria\n${ticket.acceptance}`,
    `## Locked acceptance test (test/acceptance/issue-${ticket.number}.test.ts, do not edit)\n${ticket.acceptanceTest}`,
    `## Out of scope\n${ticket.outOfScope || "(none)"}`,
    "# Repository files",
    ...context.map((file) => `## ${file.path}\n${file.content}`),
  ];
  return [
    { role: "system", content: systemPrompt },
    { role: "user", content: parts.join("\n\n") },
  ];
}

export function loadSystemPrompt(): string {
  return readFileSync(join(import.meta.dirname, "prompts", "system.md"), "utf8");
}

/** The built-in agent: one model call that returns edits. */
export async function askForEdits(
  settings: FactorySettings,
  ticket: Ticket,
  context: ContextFile[],
): Promise<{ reply: ChatReply; messages: ChatMessage[] }> {
  const messages = buildMessages(loadSystemPrompt(), ticket, context);
  return { reply: await chat(settings, messages), messages };
}
