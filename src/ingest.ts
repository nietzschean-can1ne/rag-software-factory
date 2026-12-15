import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { chunkText } from "./chunk.ts";
import { CHUNK_OVERLAP, CHUNK_SIZE, loadSettings, type Settings } from "./config.ts";
import { embed } from "./llm.ts";
import { type StoredChunk, writeChunks, writeIndexInfo } from "./store.ts";
import { startTelemetry, withSpan } from "./telemetry.ts";
import { setUsageCommand } from "./usage.ts";

/** Document files that get ingested, in a stable order so results never depend on disk order. */
export async function listDocFiles(docsDir: string): Promise<string[]> {
  const names = await readdir(docsDir);
  return names.filter((n) => /\.(md|txt)$/i.test(n)).sort();
}

/** Reads every document, cuts it into chunks, embeds each chunk, and stores the lot in LanceDB. */
export async function ingest(settings: Settings): Promise<{ files: number; chunks: number }> {
  return withSpan("ingest", { "rag.docs_dir": settings.docsDir }, async (root) => {
    root.setAttribute("langfuse.trace.name", "bakery-ingest");
    const files = await listDocFiles(settings.docsDir);
    if (files.length === 0) throw new Error(`No .md or .txt files found in ${settings.docsDir}`);
    const rows: StoredChunk[] = [];
    for (const file of files) {
      const text = await readFile(join(settings.docsDir, file), "utf8");
      const chunks = chunkText(file, text, CHUNK_SIZE, CHUNK_OVERLAP);
      const vectors = await embed(
        settings,
        "document",
        chunks.map((c) => c.text),
      );
      chunks.forEach((chunk, i) => {
        rows.push({ ...chunk, vector: vectors[i] as number[] });
      });
    }
    await withSpan("lancedb.write", { "rag.chunks": rows.length }, () =>
      writeChunks(settings.dbPath, rows),
    );
    await writeIndexInfo(settings, rows[0]?.vector.length ?? 0);
    root.setAttributes({ "rag.files": files.length, "rag.chunks": rows.length });
    root.setAttribute(
      "langfuse.observation.output",
      JSON.stringify({ files: files.length, chunks: rows.length }),
    );
    return { files: files.length, chunks: rows.length };
  });
}

async function main(): Promise<void> {
  setUsageCommand("ingest");
  const settings = loadSettings();
  const shutdown = startTelemetry(settings);
  try {
    const result = await ingest(settings);
    console.log(
      `Ingested ${result.files} files into ${result.chunks} chunks (${settings.dbPath}).`,
    );
  } finally {
    await shutdown();
  }
}
if (import.meta.main) await main();
