import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { loadSettings } from "../src/config.ts";
import { ingest } from "../src/ingest.ts";
import { type FakeOllama, startFakeOllama } from "./helpers/fakeOllama.ts";

// Simulates a crash while the chunks are being written (the real writeChunks is replaced).
vi.mock("../src/store.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/store.ts")>()),
  writeChunks: async () => {
    throw new Error("simulated crash while writing chunks");
  },
}));

let fake: FakeOllama;
let tmp: string;

beforeAll(async () => {
  fake = await startFakeOllama();
  tmp = await mkdtemp(join(tmpdir(), "bakery-ingest-crash-"));
});

afterAll(async () => {
  await fake.close();
  await rm(tmp, { recursive: true, force: true });
});

describe("ingest that stops halfway", () => {
  it("leaves no stale embedder.json behind", async () => {
    const docsDir = join(tmp, "docs");
    const dbPath = join(tmp, "db");
    await mkdir(docsDir);
    await mkdir(dbPath);
    await writeFile(join(docsDir, "menu.md"), "Comet Croissant is $4.50.");
    // An old file that describes a different model than the one now in use.
    await writeFile(
      join(dbPath, "embedder.json"),
      JSON.stringify({ provider: "gemini", model: "old-model", dimensions: 768 }),
    );
    const settings = loadSettings({
      LLM_PROVIDER: "ollama",
      OLLAMA_HOST: fake.url,
      DOCS_DIR: docsDir,
      DB_PATH: dbPath,
    });

    await expect(ingest(settings)).rejects.toThrow("simulated crash");
    expect(existsSync(join(dbPath, "embedder.json"))).toBe(false);
  });
});
