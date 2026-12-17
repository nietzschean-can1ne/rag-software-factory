/**
 * Our own addition to the Open Factory Spec, not part of it: a small model can edit a file it never
 * looked at. It guesses what the file contains (for example that a server uses Express), and every
 * edit misses. The agent loop remembers which files the model has read, or written itself, during the
 * stage. An edit_file on any other file is not applied: the model is told to read first and is given
 * the file's content in the same answer, so no turn is wasted. The file then counts as read, so the
 * next edit goes through.
 */

export const readFirstMessage = (path: string, content: string) =>
  `You must read ${path} before you edit it, and your edit was not applied. Here is the file; send your edit again, with old_text copied from it:\n${content}`;

export function readBeforeEditGuard() {
  const seen = new Set<string>();
  return {
    /** Notes that the model has seen this file (read_file, or a write_file of its own). */
    markRead: (path: string) => void seen.add(path),
    /** True when the model has seen this file during the stage. */
    hasRead: (path: string) => seen.has(path),
  };
}
