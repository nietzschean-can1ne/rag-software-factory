import type { Chunk } from "./types.ts";

/**
 * Splits text into overlapping windows of `size` characters. Each window starts
 * `size - overlap` characters after the previous one, so a sentence cut at one
 * boundary still appears whole in the next chunk. CRLF line endings are
 * normalized first so Windows and Unix checkouts give identical chunks.
 */
export function chunkText(source: string, text: string, size: number, overlap: number): Chunk[] {
  if (size <= 0) throw new Error("size must be positive");
  if (overlap < 0) throw new Error("overlap must not be negative");
  if (overlap >= size) throw new Error("overlap must be smaller than size");
  const clean = text.replace(/\r\n?/g, "\n");
  const stride = size - overlap;
  const chunks: Chunk[] = [];
  for (let start = 0; start < clean.length; start += stride) {
    const piece = clean.slice(start, start + size).trim();
    if (piece.length > 0) {
      const index = chunks.length;
      chunks.push({ id: `${source}#${index}`, source, index, text: piece });
    }
    if (start + size >= clean.length) break;
  }
  return chunks;
}
