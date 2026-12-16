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
    const data = (await response.json()) as {
      answer: string;
      sources: { id: string; url: string }[];
    };
    expect(response.status).toBe(200);
    expect(data.sources.length).toBe(3);
    // Strict TypeScript: a list item may be undefined. Check it before you use it.
    const first = data.sources[0];
    if (!first) throw new Error("expected a source");
    expect(first.id).not.toBe("");
    expect(first.url).not.toBe("");
  });
});

describe("GET /api/passage", () => {
  it("returns the passage text for a valid id", async () => {
    const response = await fetch(`${app.url}/api/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ question: "When are you open on Sunday?" }),
    });
    const data = (await response.json()) as {
      answer: string;
      sources: { id: string; url: string }[];
    };
    expect(response.status).toBe(200);
    expect(data.sources.length).toBe(3);
    // Strict TypeScript: a list item may be undefined. Check it before you use it.
    const first = data.sources[0];
    if (!first) throw new Error("expected a source");
    expect(first.id).not.toBe("");
    expect(first.url).not.toBe("");

    const passageResponse = await fetch(`${app.url}${first.url}`);
    const passageData = (await passageResponse.json()) as {
      id: string;
      source: string;
      text: string;
    };
    expect(passageResponse.status).toBe(200);
    expect(passageData.id).toBe(first.id);
    expect(passageData.source).toBe("opening-hours.md");
    expect(passageData.text).toContain("Sunday: 8:00 am to 2:00 pm");
  });

  it("returns 404 for a non-existent id", async () => {
    const response = await fetch(`${app.url}/api/passage?id=nothing.md%230`);
    const data = (await response.json()) as { error: string };
    expect(response.status).toBe(404);
    expect(data.error).toBe("Passage not found.");
  });

  it("returns 400 for a missing id", async () => {
    const response = await fetch(`${app.url}/api/passage`);
    const data = (await response.json()) as { error: string };
    expect(response.status).toBe(400);
    expect(data.error).toBe("Missing id.");
  });

  it("returns 405 for non-GET methods", async () => {
    const response = await fetch(`${app.url}/api/passage?id=opening-hours.md%230`, {
      method: "POST",
    });
    const data = (await response.json()) as { error: string };
    expect(response.status).toBe(405);
    expect(data.error).toBe("Use GET.");
  });
});
