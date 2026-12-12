import * as lancedb from "@lancedb/lancedb";
import { AppError } from "./llm.ts";
import { distanceToScore } from "./similarity.ts";
import type { Chunk, ScoredChunk } from "./types.ts";

const TABLE = "chunks";

export interface StoredChunk extends Chunk {
  vector: number[];
}

/** Replaces the whole chunk table. (Version zero re-ingests everything; there is no incremental update.) */
export async function writeChunks(dbPath: string, rows: StoredChunk[]): Promise<void> {
  const db = await lancedb.connect(dbPath);
  await db.createTable(TABLE, rows as unknown as Record<string, unknown>[], { mode: "overwrite" });
}

/** Flat (exact) search: compares the question against every stored chunk by cosine similarity. */
export async function searchChunks(
  dbPath: string,
  queryVector: number[],
  k: number,
): Promise<ScoredChunk[]> {
  const db = await lancedb.connect(dbPath);
  if (!(await db.tableNames()).includes(TABLE)) {
    throw new AppError("The bakery documents have not been loaded yet. Run: npm run ingest", 503);
  }
  const table = await db.openTable(TABLE);
  const rows = await table.vectorSearch(queryVector).distanceType("cosine").limit(k).toArray();
  return rows.map((r) => ({
    id: String(r.id),
    source: String(r.source),
    index: Number(r.index),
    text: String(r.text),
    score: distanceToScore(Number(r._distance)),
  }));
}
