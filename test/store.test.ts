import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cosineSimilarity } from "../src/similarity.ts";
import { searchChunks, writeChunks } from "../src/store.ts";

let tmp: string;
let dbPath: string;

const rows = [
  { id: "a.md#0", source: "a.md", index: 0, text: "alpha", vector: [1, 0, 0] },
  { id: "a.md#1", source: "a.md", index: 1, text: "beta", vector: [0.6, 0.8, 0] },
  { id: "b.md#0", source: "b.md", index: 0, text: "gamma", vector: [0, 0, 1] },
];

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "bakery-store-"));
  dbPath = join(tmp, "db");
  await writeChunks(dbPath, rows);
});

afterAll(() => rm(tmp, { recursive: true, force: true }));

describe("searchChunks", () => {
  it("returns the closest chunks first, scored by cosine similarity", async () => {
    const query = [1, 0.2, 0];
    const found = await searchChunks(dbPath, query, 2);
    expect(found.map((c) => c.id)).toEqual(["a.md#0", "a.md#1"]);
    for (const hit of found) {
      const row = rows.find((r) => r.id === hit.id);
      expect(hit.score).toBeCloseTo(cosineSimilarity(query, row?.vector ?? []), 5);
    }
  });

  it("returns fewer than k when the table is smaller", async () => {
    expect(await searchChunks(dbPath, [0, 0, 1], 10)).toHaveLength(3);
  });

  it("replaces old data when written again", async () => {
    const other = join(tmp, "db-overwrite");
    await writeChunks(other, rows);
    await writeChunks(other, rows.slice(0, 1));
    expect(await searchChunks(other, [1, 0, 0], 3)).toHaveLength(1);
  });
});
