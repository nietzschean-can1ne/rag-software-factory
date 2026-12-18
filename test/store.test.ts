import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadSettings } from "../src/config.ts";
import { cosineSimilarity } from "../src/similarity.ts";
import { assertIndexMatches, getChunk, searchChunks, writeChunks } from "../src/store.ts";

let tmp: string;
let dbPath: string;

const rows = [
  { id: "a.md#0", source: "a.md", index: 0, text: "alpha", vector: [1, 0, 0] },
  { id: "a.md#1", source: "a.md", index: 1, text: "beta", vector: [0.6, 0.8, 0] },
  { id: "b.md#0", source: "b.md", index: 0, text: "gamma", vector: [0, 0, 1] },
  { id: "baker's.md#0", source: "baker's.md", index: 0, text: "apostrophe", vector: [0, 1, 0] },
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
    expect(await searchChunks(dbPath, [0, 0, 1], 10)).toHaveLength(4);
  });

  it("replaces old data when written again", async () => {
    const other = join(tmp, "db-overwrite");
    await writeChunks(other, rows);
    await writeChunks(other, rows.slice(0, 1));
    expect(await searchChunks(other, [1, 0, 0], 3)).toHaveLength(1);
  });
});

describe("getChunk", () => {
  it("returns the matching chunk without the vector column", async () => {
    const chunk = await getChunk(dbPath, "a.md#1");
    expect(chunk).toEqual({ id: "a.md#1", source: "a.md", index: 1, text: "beta" });
    expect(chunk).not.toHaveProperty("vector");
  });

  it("escapes single quotes and ignores SQL (Structured Query Language) injection payloads", async () => {
    const apostrophe = await getChunk(dbPath, "baker's.md#0");
    expect(apostrophe?.text).toBe("apostrophe");
    expect(await getChunk(dbPath, "' OR '1'='1")).toBeUndefined();
    expect(await getChunk(dbPath, "a.md#0' OR 1=1 --")).toBeUndefined();
  });

  it("returns undefined for an unknown id", async () => {
    expect(await getChunk(dbPath, "missing.md#0")).toBeUndefined();
  });
});

describe("assertIndexMatches", () => {
  it("treats a partial embedder.json without required fields as built by an older version", async () => {
    const partialDb = join(tmp, "partial-info");
    await mkdir(partialDb, { recursive: true });
    await writeFile(join(partialDb, "embedder.json"), "{}");
    const settings = loadSettings({ LLM_PROVIDER: "ollama", DB_PATH: partialDb });
    await expect(assertIndexMatches(settings)).rejects.toThrow(/built by an older version/);
  });
});
