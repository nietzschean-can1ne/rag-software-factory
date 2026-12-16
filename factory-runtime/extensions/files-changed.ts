import { listChanges } from "../guard.ts";

/**
 * Our own addition to the Open Factory Spec: a stage that must change files really did.
 *
 * Seen in a real run (issue 22): the model read a file, then pasted its new code into its chat
 * answer and never called `write_file`. Nothing changed, and the later `verify` check failed with a
 * reason that did not say so. Two small pieces fix that:
 *   1. the `files-changed` check, run after the stage, fails with the plain reason;
 *   2. a repair turn inside the agent loop tells the model to save its work, before the check fails.
 */

export const NO_FILE_SAVED = "the model did not save any file (no write_file call)";

/** The `files-changed` check: at least one file in the worktree is new, changed or deleted. */
export async function filesChanged(ctx: { cwd: string }): Promise<{ ok: boolean; output: string }> {
  const changes = await listChanges(ctx.cwd);
  return changes.length > 0 ? { ok: true, output: "" } : { ok: false, output: NO_FILE_SAVED };
}

const SAVE_REPAIR_ASK =
  "You did not save any file. Code written in your answer is lost. Save your changes now: make a tool call to edit_file (an existing file: path, old_text, new_text) or write_file (a new file: path, content) for each file you changed. Send only the tool call, as valid JSON (escape every double quote and backslash inside the content), with no other text.";

/**
 * Called by the agent loop when the model gives its final answer.
 * Returns the message to send back when the stage must save a file and the model has not
 * (one repair turn only), else null.
 */
export function saveRepairMessage(
  mustWriteFile: boolean | undefined,
  savedAFile: boolean,
  alreadyAsked: boolean,
): string | null {
  return mustWriteFile && !savedAFile && !alreadyAsked ? SAVE_REPAIR_ASK : null;
}
