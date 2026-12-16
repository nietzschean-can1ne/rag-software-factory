/**
 * Our own addition to the Open Factory Spec, not part of it: a small model often leaves a .ts file
 * that does not even parse (a missing comma, a cut-off template literal) and only learns it at the
 * very end, when `npm run verify` fails. Right after each edit the agent loop asks this file whether
 * the new text parses; if not, the edit is taken back and the model gets the parse error with the
 * lines around it. Node's built-in TypeScript stripper only parses (it does not type-check), so it
 * costs nothing and adds no dependency.
 */
import { stripTypeScriptTypes } from "node:module";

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

export const syntaxMessage = (path: string, problem: string) =>
  `This edit leaves ${path} with a syntax error, so it was not kept: ${problem}\nRetry that one edit with the code fixed. Remember: edit_file replaces only the lines of old_text and the rest of the file stays. If new_text holds a whole block with its closing braces, put the whole block in old_text too (or make new_text only the lines you add).`;
