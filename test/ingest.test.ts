import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadSettings } from "../src/config.ts";
import { AppError } from "../src/errors.ts";
import { ingest } from "../src/ingest.ts";
import { type FakeOllama, startFakeOllama } from "./helpers/fakeOllama.ts";

let fake: FakeOllama;
let tmp: string;

beforeAll(async () => {
  fake = await startFakeOllama();
  tmp = await mkdtemp(join(tmpdir(), "bakery-ingest-"));
});

afterAll(async () => {
  await fake.close();
  await rm(tmp, { recursive: true, force: true });
});

beforeEach(() => {
  fake.requests.length = 0;
});

describe("ingest empty-document handling", () => {
  it("skips empty files without calling embed on them", async () => {
    const docsDir = await mkdtemp(join(tmp, "docs-mixed-"));
    await writeFile(join(docsDir, "empty.md"), "   \n\n  ");
    await writeFile(join(docsDir, "menu.md"), "Comet Croissant is $4.50.");
    const settings = loadSettings({
      LLM_PROVIDER: "ollama",
      OLLAMA_HOST: fake.url,
      DOCS_DIR: docsDir,
      DB_PATH: join(tmp, "db-mixed"),
    });

    const result = await ingest(settings);
    expect(result).toEqual({ files: 2, chunks: 1 });
    expect(fake.requests.filter((r) => r.path === "/api/embed")).toHaveLength(1);
  });

  it("throws an AppError when all documents are empty", async () => {
    const docsDir = await mkdtemp(join(tmp, "docs-empty-"));
    await writeFile(join(docsDir, "a.md"), "");
    await writeFile(join(docsDir, "b.txt"), "   \r\n\t  ");
    const settings = loadSettings({
      LLM_PROVIDER: "ollama",
      OLLAMA_HOST: fake.url,
      DOCS_DIR: docsDir,
      DB_PATH: join(tmp, "db-empty"),
    });

    const error = await ingest(settings).catch((e) => e);
    expect(error).toBeInstanceOf(AppError);
    expect(error.message).toContain("are empty");
    expect(fake.requests).toHaveLength(0);
  });
});
