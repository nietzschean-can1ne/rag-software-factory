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

describe("GET /api/health", () => {
  it("returns status 200 with the JSON body {status: 'ok'}", async () => {
    const response = await fetch(`${app.url}/api/health`, {
      method: "GET",
    });
    const data = (await response.json()) as { status: string };
    expect(response.status).toBe(200);
    expect(data.status).toBe("ok");
  });

  it("returns status 405 with the JSON body {error: 'Use GET.'} for other methods", async () => {
    const methods = ["POST", "PUT", "DELETE", "PATCH"];
    for (const method of methods) {
      const response = await fetch(`${app.url}/api/health`, {
        method,
      });
      const data = (await response.json()) as { error: string };
      expect(response.status).toBe(405);
      expect(data.error).toBe("Use GET.");
    }
  });
});
