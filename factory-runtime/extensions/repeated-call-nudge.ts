/**
 * Our own addition to the Open Factory Spec, not part of it: a small model can repeat one tool call
 * forever. The agent loop remembers each call; an exact repeat is not run again, and the model is
 * told to finish instead. A file write changes what a repeated call would see, so it clears the memory.
 * A call that failed (for example an edit_file whose old_text did not match) is not remembered and
 * clears the memory: nothing was done, and the read_file the model makes next is a real step, not a repeat.
 * A call that fails twice with the same arguments, with no file written in between, is a loop of its
 * own: its error gets one more sentence telling the model to change something first.
 * A run_tests whose tests failed counts as a failed call: it solved nothing, so it is never answered
 * with "finish now" (the model would stop with failing tests and its work would be thrown away).
 */

/** True when a call that ran without an error still reports a failure. */
export const reportsFailure = (name: string, result: string) =>
  name === "run_tests" && result.startsWith("Tests failed");

/** The sentence added to a call that failed the same way before. */
export const failedAgain = (name: string) =>
  name === "run_tests"
    ? "\nThe tests failed the same way last time and no file changed since. Fix the errors above with edit_file first, then run run_tests again."
    : "\nYou sent this exact call before and it failed the same way. Do not send it again: change old_text or new_text.";

export const REPEAT_NUDGE =
  "You already did this exact call and nothing has changed. Do not repeat it. Finish now: answer with a short summary and no tool call.";

export function repeatedCallGuard() {
  const done = new Set<string>();
  const failedBefore = new Set<string>();
  const keyOf = (call: { name: string; args: unknown }) =>
    `${call.name} ${JSON.stringify(call.args)}`;
  return {
    /** True when this exact call was already made and nothing was written since. */
    isRepeat: (call: { name: string; args: unknown }) => done.has(keyOf(call)),
    /** A call failed: forget everything, so the model can read the file again and retry. True when this exact call failed before. */
    failed(call: { name: string; args: unknown }) {
      done.clear();
      const key = keyOf(call);
      const again = failedBefore.has(key);
      failedBefore.add(key);
      return again;
    },
    /** Remembers a call that succeeded. Running the same tests again is only new after a file changed. */
    record(call: { name: string; args: unknown }) {
      if (call.name === "write_file" || call.name === "edit_file") {
        done.clear();
        failedBefore.clear();
      }
      done.add(keyOf(call));
    },
  };
}
