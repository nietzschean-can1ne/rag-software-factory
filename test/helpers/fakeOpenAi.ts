import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fakeEmbedding } from "./fakeOllama.ts";

export interface RecordedOpenAiRequest {
  path: string;
  authorization: string | undefined;
  body: Record<string, unknown>;
}

export interface FakeOpenAi {
  /** Use as OPENAI_BASE_URL (it already ends in /v1, like the real one). */
  url: string;
  requests: RecordedOpenAiRequest[];
  /** Requests to a path ending with this text fail with the given status and OpenAI-style error body. */
  failWith: Map<string, { status: number; message: string; code?: string }>;
  /** Decides the answer text from the prompt. Default: "FAKE OPENAI ANSWER [1]". */
  reply: (prompt: string) => string;
  close: () => Promise<void>;
}

/** A stand-in for the OpenAI REST API so tests never call OpenAI. Same word-hashing vectors as the fake Ollama. */
export async function startFakeOpenAi(): Promise<FakeOpenAi> {
  const fake: FakeOpenAi = {
    url: "",
    requests: [],
    failWith: new Map(),
    reply: () => "FAKE OPENAI ANSWER [1]",
    close: async () => {},
  };
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const part of req) chunks.push(part);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    const path = req.url ?? "";
    fake.requests.push({ path, authorization: req.headers.authorization, body });
    const json = (status: number, payload: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    for (const [suffix, failure] of fake.failWith) {
      if (path.endsWith(suffix)) {
        return json(failure.status, {
          error: { message: failure.message, code: failure.code ?? null },
        });
      }
    }
    if (path === "/v1/embeddings") {
      const input = body.input as string[];
      // Answer in reverse order but with indexes, as a real server may: the provider must sort.
      const data = input.map((text, index) => ({ index, embedding: fakeEmbedding(text) }));
      return json(200, { data: data.reverse() });
    }
    if (path === "/v1/chat/completions") {
      const messages = body.messages as { content: string }[];
      return json(200, {
        choices: [
          {
            message: { role: "assistant", content: fake.reply(messages[0]?.content ?? "") },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 11, completion_tokens: 5 },
      });
    }
    json(404, { error: { message: "not found" } });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  fake.close = () => new Promise((resolve) => server.close(() => resolve()));
  return fake;
}
