import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeModel {
  url: string;
  requests: { path: string; authorization: string | undefined; body: Record<string, unknown> }[];
  /** Decides the model's answer text from the request body. */
  reply: (body: Record<string, unknown>) => string;
  close: () => Promise<void>;
}

/** A stand-in for an OpenAI-compatible chat endpoint (like Gemini's) so tests never call a real model. */
export async function startFakeModel(): Promise<FakeModel> {
  const fake: FakeModel = { url: "", requests: [], reply: () => "", close: async () => {} };
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const part of req) chunks.push(part);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    fake.requests.push({ path: req.url ?? "", authorization: req.headers.authorization, body });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [{ message: { role: "assistant", content: fake.reply(body) } }],
        usage: { prompt_tokens: 100, completion_tokens: 20 },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake.close = () => new Promise((resolve) => server.close(() => resolve()));
  return fake;
}
