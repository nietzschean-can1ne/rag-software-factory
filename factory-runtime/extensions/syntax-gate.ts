/**
 * Our own addition to the Open Factory Spec, not part of it: a small model often leaves a .ts file
 * that does not even parse (a missing comma, a cut-off template literal) and only learns it at the
 * very end, when `npm run verify` fails. Right after each edit the agent loop asks this file whether
 * the new text parses; if not, the edit is taken back and the model gets the parse error with the
 * lines around it. Node's built-in TypeScript stripper only parses (it does not type-check), so it
 * costs nothing and adds no dependency (Node prints one "experimental" warning the first time).
 *
 * Its most common cause is a restated block: the model gives only the first line of a block as
 * old_text and then writes the whole block, changed, in new_text, so the old lines stay below the
 * new ones. Before rejecting such an edit, the agent loop tries that reading (restatedBlockEnds).
 */
import { stripTypeScriptTypes } from "node:module";

/** How far below old_text a restated block may end. */
const MAX_BLOCK_LINES = 60;

/** The parse error (with a few numbered lines around it), or undefined when the text parses. */
export function syntaxProblem(content: string): string | undefined {
  try {
    stripTypeScriptTypes(content);
    return undefined;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Node puts the line number at the very start of the stack, as ":<line>".
    const line = Number(/^:(\d+)/.exec(error instanceof Error ? (error.stack ?? "") : "")?.[1]);
    const lines = content.split("\n");
    const found = Number.isInteger(line) && line > 0;
    const from = found ? Math.max(1, line - 3) : 1;
    const to = found ? Math.min(lines.length, line + 3) : Math.min(lines.length, 6);
    const around = lines
      .slice(from - 1, to)
      .map((text, i) => `${from + i}${from + i === line ? " >" : ": "} ${text}`)
      .join("\n");
    return `${message}${found ? ` (line ${line})` : ""}\n${around}`;
  }
}

/**
 * The restated-block readings of an edit, as how many more lines below old_text (which ends just
 * before `below`) to replace, longest first. A reading ends at a line equal to new_text's last line,
 * and every line it adds must also be in new_text, so nothing the model did not write out is lost.
 * The caller keeps the first reading whose result parses.
 */
export function restatedBlockEnds(
  lines: readonly string[],
  below: number,
  newText: string,
): number[] {
  const restated = newText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const last = restated.at(-1);
  if (last === undefined) return [];
  const known = new Set(restated);
  const ends: number[] = [];
  for (let i = below; i < lines.length && i < below + MAX_BLOCK_LINES; i++) {
    const line = (lines[i] ?? "").trim();
    if (line !== "" && !known.has(line)) break;
    if (line === last) ends.push(i - below + 1);
  }
  return ends.reverse();
}

export const restatedMessage = (path: string) =>
  `Edited ${path}: new_text restates the block that starts at old_text, so the old lines of that block, down to new_text's last line, were replaced too.`;

export const syntaxMessage = (path: string, problem: string) =>
  `This edit leaves ${path} with a syntax error, so it was not kept: ${problem}\nRetry that one edit with the code fixed. Remember: edit_file replaces only the lines of old_text and the rest of the file stays. If new_text holds a whole block with its closing braces, put the whole block in old_text too (or make new_text only the lines you add).`;
