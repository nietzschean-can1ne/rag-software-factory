import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fakeEmbedding } from "./fakeOllama.ts";

export interface RecordedGeminiRequest {
  path: string;
  apiKey: string | undefined;
  body: Record<string, unknown>;
}

export interface FakeGemini {
  /** Use as GEMINI_BASE_URL. */
  url: string;
  requests: RecordedGeminiRequest[];
  /** Requests to a path ending with this text fail with the given HTTP status and Google-style error body. */
  failWith: Map<string, { status: number; message: string }>;
  /** Decides the answer text from the prompt. Default: "FAKE GEMINI ANSWER [1]". */
  reply: (prompt: string) => string;
  close: () => Promise<void>;
}

/** A stand-in for the Gemini REST API so tests never call Google. Same word-hashing vectors as the fake Ollama. */
export async function startFakeGemini(): Promise<FakeGemini> {
  const fake: FakeGemini = {
    url: "",
    requests: [],
    failWith: new Map(),
    reply: () => "FAKE GEMINI ANSWER [1]",
    close: async () => {},
  };
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const part of req) chunks.push(part);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    const path = req.url ?? "";
    const apiKey = req.headers["x-goog-api-key"];
    fake.requests.push({ path, apiKey: typeof apiKey === "string" ? apiKey : undefined, body });
    const json = (status: number, payload: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    for (const [suffix, failure] of fake.failWith) {
      if (path.endsWith(suffix)) {
        return json(failure.status, { error: { code: failure.status, message: failure.message } });
      }
    }
    if (path.endsWith(":batchEmbedContents")) {
      const requests = body.requests as { content: { parts: { text: string }[] } }[];
      return json(200, {
        embeddings: requests.map((r) => ({
          values: fakeEmbedding(r.content.parts[0]?.text ?? ""),
        })),
      });
    }
    if (path.endsWith(":generateContent")) {
      const prompt = (body.contents as { parts: { text: string }[] }[])[0]?.parts[0]?.text ?? "";
      return json(200, {
        candidates: [
          {
            content: { role: "model", parts: [{ text: fake.reply(prompt) }] },
            finishReason: "STOP",
          },
        ],
        usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 5 },
      });
    }
    json(404, { error: { code: 404, message: "not found" } });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1beta`;
  fake.close = () => new Promise((resolve) => server.close(() => resolve()));
  return fake;
}
