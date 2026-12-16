import type { ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type FakeOllama, startFakeOllama } from "../helpers/fakeOllama.ts";
import { appEnv, freePort, startApp } from "../helpers/run.ts";

let fake: FakeOllama;
let tmp: string;
let app: { child: ChildProcess; url: string };

beforeAll(async () => {
  fake = await startFakeOllama();
  tmp = await mkdtemp(join(tmpdir(), "bakery-acceptance-"));
  app = await startApp(
    appEnv({
      LLM_PROVIDER: "ollama",
      OLLAMA_HOST: fake.url,
      DB_PATH: join(tmp, "db"),
      PORT: String(await freePort()),
    }),
  );
});

afterAll(async () => {
  app.child.kill();
  await fake.close();
  await rm(tmp, { recursive: true, force: true });
});

describe("POST /api/ask", () => {
  it("returns the answer with its sources", async () => {
    const response = await fetch(`${app.url}/api/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ question: "When are you open on Sunday?" }),
    });
    const data = (await response.json()) as { answer: string; sources: { id: string }[] };
    expect(response.status).toBe(200);
    expect(data.sources.length).toBe(3);
    // Strict TypeScript: a list item may be undefined. Check it before you use it.
    const first = data.sources[0];
    if (!first) throw new Error("expected a source");
    expect(first.id).not.toBe("");
  });
});
