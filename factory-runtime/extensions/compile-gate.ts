import type { CommandResult } from "../checks.ts";

/**
 * Our own addition to the Open Factory Spec, not part of it: the compile gate of the `write-tests`
 * stage. A small model often writes an acceptance test that does not even compile, and a test that
 * fails for that reason proves nothing about the feature. So when the model gives its final answer,
 * the runtime compiles the project and sends the compile errors back to the model as a repair turn,
 * at most `MAX_REPAIRS` times; after that the stage fails with the errors. (Layout is not its job:
 * extensions/auto-format.ts formats the worktree before the stage's checks.) verify-gate.ts does the
 * same for the implement stage with `npm run verify`.
 */

/** How many times a final check (this gate or verify-gate.ts) may send the model back to fix its work. */
export const MAX_REPAIRS = 2;

/**
 * The TypeScript compile errors that belong to one file, or null when it compiles. The whole project
 * is checked (a file cannot be checked alone: the settings live in tsconfig.json), but only lines
 * about `path` count, so another file's problem is never blamed on it.
 */
export async function compileErrors(
  path: string,
  runCommand: (command: string) => Promise<CommandResult>,
): Promise<string | null> {
  const result = await runCommand("npx tsc --noEmit --pretty false");
  if (result.ok) return null;
  const lines: string[] = [];
  let inside = false;
  for (const line of result.output.split("\n")) {
    if (line.startsWith(path)) inside = true;
    else if (!/^\s/.test(line)) inside = false;
    if (inside) lines.push(line);
  }
  return lines.length > 0 ? lines.join("\n") : null;
}

/** The agent loop's `finalCheck` for one file: compile it. */
export function compileGate(
  path: string,
  runCommand: (command: string) => Promise<CommandResult>,
): () => Promise<string | null> {
  return () => compileErrors(path, runCommand);
}

/** The message that sends the model back to fix the compile errors. */
export function compileRepairMessage(problems: string): string {
  // TS2532 and TS18048 are "possibly undefined": a small model answers with `!`, which hides a real gap.
  const hint = /TS2532|TS18048/.test(problems)
    ? '\nHint: a list item can be undefined. Check it first (const first = list[0]; if (!first) throw new Error("expected an item");) instead of using `!`.'
    : "";
  return `Your changes still have these errors:\n${problems}${hint}\nFix them with edit_file, then run run_tests once, then answer with one short sentence.`;
}
