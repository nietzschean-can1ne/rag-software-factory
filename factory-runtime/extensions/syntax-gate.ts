/**
 * Our own addition to the Open Factory Spec, not part of it: a small model often leaves a .ts file
 * that does not even parse (a missing comma, a cut-off template literal) and only learns it at the
 * very end, when `npm run verify` fails. Right after each edit the agent loop asks this file whether
 * the new text parses; if not, the edit is taken back and the model gets the parse error with the
 * lines around it. Two steps, both Node's own and neither runs the code: the built-in TypeScript
 * stripper reads the TypeScript syntax (no type check; Node prints one "experimental" warning the
 * first time), then `node --check` reads the result as a module, whose rules are stricter: for
 * example a name may be declared only once at the top of a module. No dependency is added.
 *
 * Its most common cause is a restated block: the model gives only the first line of a block as
 * old_text and then writes the whole block, changed, in new_text, so the old lines stay below the
 * new ones. Before rejecting such an edit, the agent loop tries that reading (restatedBlockEnds).
 * Another is a second copy: the model adds a new version of a function at the end of the file
 * instead of changing the one it has; the module check rejects that and the message says what to do.
 */
import { spawnSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";

/** How far below old_text a restated block may end. */
const MAX_BLOCK_LINES = 60;

/** The parse error (with a few numbered lines around it), or undefined when the text parses. */
export function syntaxProblem(content: string): string | undefined {
  let script: string;
  try {
    script = stripTypeScriptTypes(content);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Node puts the line number at the very start of the stack, as ":<line>".
    const line = Number(/^:(\d+)/.exec(error instanceof Error ? (error.stack ?? "") : "")?.[1]);
    return withLines(content, message, line);
  }
  // Stripping keeps every position (types become spaces), so the line numbers are the file's.
  const check = spawnSync(process.execPath, ["--input-type=module", "--check"], {
    input: script,
    encoding: "utf8",
  });
  const stderr = check.stderr ?? "";
  const message = /^SyntaxError: (.*)$/m.exec(stderr)?.[1];
  // Only a reported syntax error counts; if the check itself could not run, the edit is not blamed.
  if (check.status === 0 || message === undefined) return undefined;
  return withLines(content, message, Number(/\[stdin\]:(\d+)/.exec(stderr)?.[1]));
}

/** The message, with the numbered lines around `line` (marked with ">") when the line is known. */
function withLines(content: string, message: string, line: number): string {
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

export const syntaxMessage = (path: string, problem: string) => {
  const secondCopy = /has already been declared/.test(problem)
    ? " Do not add a second copy of something the file already has: to change it, edit the existing one (its first line as old_text, the whole new version as new_text), and add only new functions at the end."
    : "";
  return `This edit leaves ${path} with a syntax error, so it was not kept: ${problem}\nRetry that one edit with the code fixed.${secondCopy} Remember: edit_file replaces only the lines of old_text and the rest of the file stays. If new_text holds a whole block with its closing braces, put the whole block in old_text too (or make new_text only the lines you add).`;
};
