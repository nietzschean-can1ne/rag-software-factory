/**
 * Our own addition to the Open Factory Spec, not part of it: a small model can repeat one tool call
 * forever. The agent loop remembers each call; an exact repeat is not run again, and the model is
 * told to finish instead. A file write changes what a repeated call would see, so it clears the memory.
 * A call that failed (for example an edit_file whose old_text did not match) is not remembered and
 * clears the memory: nothing was done, and the read_file the model makes next is a real step, not a repeat.
 */

export const REPEAT_NUDGE =
  "You already did this exact call and nothing has changed. Do not repeat it. Finish now: answer with a short summary and no tool call.";

export function repeatedCallGuard() {
  const done = new Set<string>();
  const keyOf = (call: { name: string; args: unknown }) =>
    `${call.name} ${JSON.stringify(call.args)}`;
  return {
    /** True when this exact call was already made and nothing was written since. */
    isRepeat: (call: { name: string; args: unknown }) => done.has(keyOf(call)),
    /** A call failed: forget everything, so the model can read the file again and retry. */
    failed: () => done.clear(),
    /** Remembers a call that succeeded. Running the same tests again is only new after a file changed. */
    record(call: { name: string; args: unknown }) {
      if (call.name === "write_file" || call.name === "edit_file") done.clear();
      done.add(keyOf(call));
    },
  };
}
