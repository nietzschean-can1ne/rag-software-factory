import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface RecordedRequest {
  path: string;
  body: Record<string, unknown>;
}

export interface FakeOllama {
  url: string;
  requests: RecordedRequest[];
  /** Next requests to this path fail with the given HTTP status (e.g. 404 = model missing). */
  failWith: Map<string, number>;
  /** Decides the answer text from the prompt. Default: "FAKE ANSWER [1]". */
  reply: (prompt: string) => string;
  close: () => Promise<void>;
}

const DIMS = 768;

/** Hashes each word into one of 768 buckets, then normalizes: similar wording gives similar vectors. */
export function fakeEmbedding(text: string): number[] {
  const vector = new Array<number>(DIMS).fill(0);
  for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    if (word === "search_document" || word === "search_query") continue;
    let hash = 5381;
    for (const ch of word) hash = (hash * 33 + ch.charCodeAt(0)) >>> 0;
    const bucket = hash % DIMS;
    vector[bucket] = (vector[bucket] ?? 0) + 1;
  }
  const norm = Math.sqrt(vector.reduce((sum, x) => sum + x * x, 0)) || 1;
  return vector.map((x) => x / norm);
}

/** A stand-in for Ollama's HTTP API so tests never need real models. */
export async function startFakeOllama(): Promise<FakeOllama> {
  const fake: FakeOllama = {
    url: "",
    requests: [],
    failWith: new Map(),
    reply: () => "FAKE ANSWER [1]",
    close: async () => {},
  };
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const part of req) chunks.push(part);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    const path = req.url ?? "";
    fake.requests.push({ path, body });
    const failure = fake.failWith.get(path);
    const json = (status: number, payload: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    if (failure)
      return json(failure, { error: `model "${body.model}" not found, try pulling it first` });
    if (path === "/api/embed") {
      return json(200, { embeddings: (body.input as string[]).map(fakeEmbedding) });
    }
    if (path === "/api/generate") {
      return json(200, {
        response: fake.reply(String(body.prompt)),
        done: true,
        done_reason: "stop",
        prompt_eval_count: 11,
        eval_count: 5,
        load_duration: 3_000_000,
      });
    }
    json(404, { error: "not found" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake.close = () => new Promise((resolve) => server.close(() => resolve()));
  return fake;
}
