Write the acceptance test for this ticket, following your worker rules.

The file is `test/acceptance/issue-N.test.ts`, a Vitest test (`import { describe, expect, it } from "vitest"`). Import only files that exist in the repository; inspect the existing files first.

The feature is NOT built yet, so the test is supposed to FAIL. Do not try to make it pass.

1. Create and save the test file at `test/acceptance/issue-N.test.ts`.
2. Run the acceptance test once. It should fail because the feature is missing (a failed `expect`, or a missing export of the feature). If it fails for a mistake in your test (syntax error, wrong import of a file that does exist), fix the file once and run it once more.
3. Then stop: answer with one short sentence saying what the test checks. Do not call any more tools.

## How the test must look

It must compile with `npm run typecheck`: after you finish, the factory compiles your file and sends you any errors to fix. So:

- Import with the `.ts` extension (`../../src/x.ts`, `../helpers/run.ts`), use `import type` for types, and give every `response.json()` a type with `as`.
- Put `it(...)` directly inside `describe(...)`, never inside another function or callback.
- Start the real app as a separate process with `startApp` and call it with `fetch`. Import only things that already exist; the new behaviour is reached through the running app.

This test passes today. Yours checks the new behaviour, so it fails until the feature is built. Copy its shape:

```ts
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
```
