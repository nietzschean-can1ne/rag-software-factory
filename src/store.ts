import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as lancedb from "@lancedb/lancedb";
import type { Settings } from "./config.ts";
import { AppError } from "./errors.ts";
import { embedderOf } from "./llm.ts";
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

/** Which model made the stored vectors. Vectors from different models cannot be compared. */
interface IndexInfo {
  provider: string;
  model: string;
  dimensions: number;
}

const INFO_FILE = "embedder.json";

const describe = (info: IndexInfo) =>
  `${info.provider} (${info.model}, ${info.dimensions} dimensions)`;

function currentInfo(settings: Settings, dimensions: number): IndexInfo {
  return { ...embedderOf(settings), dimensions };
}

/** Deletes the record of which model built the chunks. Call before `writeChunks`, so a crash never leaves old info beside new chunks. */
export async function removeIndexInfo(dbPath: string): Promise<void> {
  await rm(join(dbPath, INFO_FILE), { force: true });
}

/** Records, next to the chunks, which provider and model built them. Call after `writeChunks`. */
export async function writeIndexInfo(settings: Settings, dimensions: number): Promise<void> {
  await mkdir(settings.dbPath, { recursive: true });
  await writeFile(
    join(settings.dbPath, INFO_FILE),
    JSON.stringify(currentInfo(settings, dimensions)),
  );
}

/**
 * Refuses to search vectors that another provider or model made (or that predate this check).
 * Call it before embedding the question, so a stale database never costs a request to Google.
 * The model decides the dimensions, so provider and model are what is compared.
 */
export async function assertIndexMatches(settings: Settings): Promise<void> {
  if (!existsSync(settings.dbPath)) return; // searchChunks explains that nothing was ingested yet
  const now = embedderOf(settings);
  let stored: IndexInfo | undefined;
  try {
    const parsed = JSON.parse(
      await readFile(join(settings.dbPath, INFO_FILE), "utf8"),
    ) as Partial<IndexInfo>;
    if (
      typeof parsed?.provider === "string" &&
      typeof parsed?.model === "string" &&
      typeof parsed?.dimensions === "number"
    ) {
      stored = { provider: parsed.provider, model: parsed.model, dimensions: parsed.dimensions };
    }
  } catch {
    // A database without the file was built before providers existed, or is damaged.
  }
  if (stored?.provider === now.provider && stored.model === now.model) return;
  const was = stored ? `built with ${describe(stored)}` : "built by an older version";
  throw new AppError(
    `The bakery database was ${was}, but the app is now set to ${now.provider} (${now.model}). Re-run: npm run ingest`,
    503,
  );
}
export async function getChunk(dbPath: string, id: string): Promise<Chunk | undefined> {
  const db = await lancedb.connect(dbPath);
  if (!(await db.tableNames()).includes(TABLE)) {
    throw new AppError("The bakery documents have not been loaded yet. Run: npm run ingest", 503);
  }
  const table = await db.openTable(TABLE);
  const rows = await table
    .query()
    .select(["id", "source", "index", "text"])
    .where(`id = '${id.replaceAll("'", "''")}'`)
    .limit(1)
    .toArray();
  const row = rows[0];
  if (!row) return undefined;
  return {
    id: String(row.id),
    source: String(row.source),
    index: Number(row.index),
    text: String(row.text),
  };
}
