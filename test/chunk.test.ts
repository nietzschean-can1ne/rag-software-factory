import { describe, expect, it } from "vitest";
import { chunkText } from "../src/chunk.ts";

describe("chunkText", () => {
  it("keeps short text as one chunk", () => {
    const chunks = chunkText("a.md", "hello", 500, 100);
    expect(chunks).toEqual([{ id: "a.md#0", source: "a.md", index: 0, text: "hello" }]);
  });

  it("stops once a window reaches the end, and starts each window size-overlap characters after the last", () => {
    const text = "abcdefghij".repeat(10); // 100 chars
    const chunks = chunkText("a.md", text, 40, 10);
    expect(chunks.map((c) => c.text.length)).toEqual([40, 40, 40]);
    expect(chunks[1]?.text.slice(0, 10)).toBe(chunks[0]?.text.slice(30));
    expect(chunks.map((c) => c.id)).toEqual(["a.md#0", "a.md#1", "a.md#2"]);
  });

  it("does not emit a trailing chunk when text ends exactly at a boundary", () => {
    expect(chunkText("a.md", "x".repeat(500), 500, 100)).toHaveLength(1);
  });

  it("gives the same chunks for CRLF and LF text", () => {
    const lf = "line one\nline two\nline three\n".repeat(30);
    expect(chunkText("a.md", lf.replaceAll("\n", "\r\n"), 100, 20)).toEqual(
      chunkText("a.md", lf, 100, 20),
    );
  });

  it("drops empty and whitespace-only text", () => {
    expect(chunkText("a.md", "", 500, 100)).toEqual([]);
    expect(chunkText("a.md", "  \n\n  ", 500, 100)).toEqual([]);
  });

  it("rejects non-positive size, negative overlap, or overlap not smaller than size", () => {
    expect(() => chunkText("a.md", "text", 0, 0)).toThrow("size");
    expect(() => chunkText("a.md", "text", -10, 0)).toThrow("size");
    expect(() => chunkText("a.md", "text", 100, -1)).toThrow("overlap");
    expect(() => chunkText("a.md", "text", 100, 100)).toThrow("overlap");
  });
});
