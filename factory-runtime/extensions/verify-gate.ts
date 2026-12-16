/**
 * Our own addition to the Open Factory Spec, not part of it: the verify gate of a stage whose checks
 * include `verify` (implement). A small model often gives its final answer while `npm run verify`
 * still fails (it ran run_tests, saw errors, and stopped). The stage's checks would then throw all
 * its edits away and start the next attempt from nothing, although the fix is often one line. So
 * when the model answers, the runtime formats the worktree and runs `npm run verify`, and sends the
 * problems back in the same conversation, like the compile gate (at most MAX_REPAIRS times). The
 * stage's own checks still run afterwards; this only keeps the model's work while it can be fixed.
 */
import type { CommandResult } from "../checks.ts";
import { formatWorktree } from "./auto-format.ts";

export const VERIFY_COMMAND = "npm run verify";

/** The agent loop's `finalCheck`: verify's failing output, or null when verify passes. */
export function verifyGate(
  runCommand: (command: string) => Promise<CommandResult>,
): () => Promise<string | null> {
  return async () => {
    await formatWorktree(runCommand);
    const result = await runCommand(VERIFY_COMMAND);
    return result.ok ? null : result.output.trim();
  };
}
