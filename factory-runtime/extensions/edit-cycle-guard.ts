/**
 * Our own addition to the Open Factory Spec, not part of it: a small model can undo its own work.
 * It makes edit A, then edit B that puts the file back as it was before A, then A again, until the
 * turns run out. The agent loop remembers a fingerprint (hash) of every content each file has had
 * during the stage. A write that would bring a file back to a content it already had is taken back
 * and the model is told why.
 */
import { createHash } from "node:crypto";

export const editCycleMessage = (path: string) =>
  `This brings ${path} back to how it was before an earlier edit; your edits are undoing each other. Read the file once and make one edit that does all of it. Your change was not kept.`;

export function editCycleGuard() {
  const seen = new Map<string, Set<string>>();
  const hash = (text: string) => createHash("sha256").update(text).digest("hex");
  const known = (path: string) => {
    const set = seen.get(path) ?? new Set<string>();
    seen.set(path, set);
    return set;
  };
  return {
    /** Notes a content the file has (call with the content before a write, too: that is its first version). */
    remember: (path: string, content: string) => void known(path).add(hash(content)),
    /** True when the file has had this content before. */
    isBack: (path: string, content: string) => known(path).has(hash(content)),
  };
}
