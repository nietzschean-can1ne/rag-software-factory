/**
 * Our own addition to the Open Factory Spec, not part of it: `npm run verify` fails on formatting
 * (its lint step is `biome ci`), and a small model rarely lays code out exactly as Biome would (for
 * example single quotes where Biome writes double ones). The factory's own tolerant edits (edit_file
 * re-indents by a simple rule) do not match Biome either. So, as a person runs `npm run format`
 * before `npm run verify`, the factory formats the worktree in a stage that writes files: before the
 * agent's run_tests and before the stage's checks. Only formatting and Biome's safe fixes are
 * written; every other lint problem still fails verify.
 */
import type { CommandResult } from "../checks.ts";

export const FORMAT_COMMAND = "npm run format";

/** Formats the worktree. Never fails: a problem the formatter cannot fix is verify's to report. */
export async function formatWorktree(
  runCommand: (command: string) => Promise<CommandResult>,
  command = FORMAT_COMMAND,
): Promise<void> {
  await runCommand(command).catch(() => undefined);
}
