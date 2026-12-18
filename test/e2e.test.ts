import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type FakeOllama, startFakeOllama } from "./helpers/fakeOllama.ts";
import { appEnv, freePort, runNode, startApp } from "./helpers/run.ts";

/** Sends a request with a chosen path and Host header (fetch will not let tests do that). */
function rawStatus(port: number, path: string, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, headers: { host } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });
}

let fake: FakeOllama;
let tmp: string;
let env: NodeJS.ProcessEnv;

beforeAll(async () => {
  fake = await startFakeOllama();
  tmp = await mkdtemp(join(tmpdir(), "bakery-e2e-"));
  env = appEnv({ LLM_PROVIDER: "ollama", OLLAMA_HOST: fake.url, DB_PATH: join(tmp, "db") });
});

afterAll(async () => {
  await fake.close();
  await rm(tmp, { recursive: true, force: true });
});

describe("npm run ingest / npm run ask (real commands, fake Ollama)", () => {
  it("fails with a helpful message before anything is ingested", async () => {
    const result = await runNode(["src/ask.ts", "anything"], env);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("npm run ingest");
  });

  it("ingests the bakery documents with nomic document prefixes", async () => {
    fake.requests.length = 0;
    const result = await runNode(["src/ingest.ts"], env);
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/Ingested 5 files into \d+ chunks/);
    const embeds = fake.requests.filter((r) => r.path === "/api/embed");
    expect(embeds).toHaveLength(5); // one call per file
    for (const call of embeds) {
      for (const text of call.body.input as string[]) expect(text).toMatch(/^search_document: /);
      expect(call.body.model).toBe("nomic-embed-text");
    }
  });

  it("answers with the answer text and a Sources list, grounded on the right chunk", async () => {
    fake.requests.length = 0;
    const result = await runNode(
      ["src/ask.ts", "How", "much", "is", "a", "Comet", "Croissant?"],
      env,
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("FAKE ANSWER [1]");
    expect(result.stdout).toMatch(/Sources:\n\[1\] \S+#\d+ \(score \d\.\d{3}\)/);

    const embed = fake.requests.find((r) => r.path === "/api/embed");
    expect(embed?.body.input).toEqual(["search_query: How much is a Comet Croissant?"]);
    const generate = fake.requests.find((r) => r.path === "/api/generate");
    expect(generate?.body ?? {}).toMatchObject({
      model: "llama3.2",
      stream: false,
      options: { temperature: 0 },
    });
    const prompt = String(generate?.body.prompt);
    expect(prompt).toContain("Comet Croissant");
    expect(prompt).toContain("QUESTION: How much is a Comet Croissant?");
    expect((prompt.match(/^\[\d\] \(/gm) ?? []).length).toBe(3); // top 3
  });

  it("prints no Sources when the model refuses", async () => {
    fake.reply = () => "I don't know based on the provided documents.";
    const result = await runNode(["src/ask.ts", "Who won the football match?"], env);
    fake.reply = () => "FAKE ANSWER [1]";
    expect(result.stdout.trim()).toBe("I don't know based on the provided documents.");
  });

  it("explains how to fix a missing model", async () => {
    fake.failWith.set("/api/embed", 404);
    const result = await runNode(["src/ask.ts", "hello"], env);
    fake.failWith.clear();
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("ollama pull nomic-embed-text");
  });

  it("explains when Ollama is not running", async () => {
    const port = await freePort();
    const result = await runNode(["src/ask.ts", "hello"], {
      ...env,
      OLLAMA_HOST: `http://127.0.0.1:${port}`,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Cannot reach Ollama");
  });
});

describe("the web server (real process, fake Ollama)", () => {
  it("ingests when the database is missing, serves the page, and answers /api/ask", async () => {
    const port = await freePort();
    const appDb = join(tmp, "server-db");
    const { child, url } = await startApp({ ...env, DB_PATH: appDb, PORT: String(port) });
    try {
      expect(url).toBe(`http://127.0.0.1:${port}`);

      const page = await fetch(url);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("Moonbeam Bakery Assistant");

      const ask = (body: string) =>
        fetch(`${url}/api/ask`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        });

      const ok = await ask(JSON.stringify({ question: "When are you open on Sunday?" }));
      expect(ok.status).toBe(200);
      const data = (await ok.json()) as {
        answer: string;
        sources: { id: string; source: string; score: number }[];
      };
      expect(data.answer).toBe("FAKE ANSWER [1]");
      expect(data.sources).toHaveLength(3);
      expect(data.sources[0]).toMatchObject({
        id: expect.stringMatching(/#\d+$/),
        source: expect.any(String),
      });
      expect(typeof data.sources[0]?.score).toBe("number");

      expect((await ask("not json")).status).toBe(400);
      expect((await ask(JSON.stringify({ question: "   " }))).status).toBe(400);
      expect((await ask(JSON.stringify({ question: 5 }))).status).toBe(400);
      const tooLong = await ask(JSON.stringify({ question: "x".repeat(501) }));
      expect(tooLong.status).toBe(400);
      expect(((await tooLong.json()) as { error: string }).error).toContain("500");

      expect((await fetch(`${url}/api/ask`)).status).toBe(405);
      const plain = await fetch(`${url}/api/ask`, {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: JSON.stringify({ question: "hello" }),
      });
      expect(plain.status).toBe(415);

      const patchJson = await fetch(`${url}/api/ask`, {
        method: "POST",
        headers: { "content-type": "application/json-patch+json" },
        body: JSON.stringify({ question: "hello" }),
      });
      expect(patchJson.status).toBe(415);

      const mixedCase = await fetch(`${url}/api/ask`, {
        method: "POST",
        headers: { "content-type": "Application/JSON; charset=utf-8" },
        body: JSON.stringify({ question: "When are you open on Sunday?" }),
      });
      expect(mixedCase.status).toBe(200);

      const tooBig = await ask(JSON.stringify({ question: "x".repeat(10_500) }));
      expect(tooBig.status).toBe(413);

      // A malformed request target and a foreign Host header must not crash or reach the app.
      expect(await rawStatus(port, "//", "127.0.0.1")).toBe(400);
      expect(await rawStatus(port, "/", "evil.example")).toBe(403);
      expect(await rawStatus(port, "/", "user@127.0.0.1")).toBe(403);
      expect((await fetch(url)).status).toBe(200); // still alive
      expect((await fetch(`${url}/nope`)).status).toBe(404);

      fake.failWith.set("/api/generate", 404);
      const missing = await ask(JSON.stringify({ question: "hello" }));
      fake.failWith.clear();
      expect(missing.status).toBe(503);
      expect(((await missing.json()) as { error: string }).error).toContain("ollama pull llama3.2");

      // A second copy on the same port must fail clearly instead of hanging.
      const clash = await runNode(["src/start.ts"], { ...env, DB_PATH: appDb, PORT: String(port) });
      expect(clash.code).toBe(1);
      expect(clash.stderr).toContain(`Port ${port} is already in use`);
      expect(clash.stderr).toContain("PORT=");
    } finally {
      child.kill();
    }
  });

  it("re-ingests when the database directory exists but has no embedder.json", async () => {
    const port = await freePort();
    const emptyDbDir = join(tmp, "empty-server-db");
    await mkdir(emptyDbDir, { recursive: true });
    const { child, url } = await startApp({ ...env, DB_PATH: emptyDbDir, PORT: String(port) });
    try {
      const ok = await fetch(`${url}/api/ask`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: "When are you open on Sunday?" }),
      });
      expect(ok.status).toBe(200);
    } finally {
      child.kill();
    }
  });
});
