import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface RecordedAnthropicRequest {
  path: string;
  apiKey: string | undefined;
  version: string | undefined;
  body: Record<string, unknown>;
}

export interface FakeAnthropic {
  /** Use as ANTHROPIC_BASE_URL (it already ends in /v1, like the real one). */
  url: string;
  requests: RecordedAnthropicRequest[];
  /** Requests fail with this status and Anthropic-style error body while it is set. */
  failWith: { status: number; message: string } | undefined;
  /** Decides the answer text from the prompt. Default: "FAKE CLAUDE ANSWER [1]". */
  reply: (prompt: string) => string;
  close: () => Promise<void>;
}

/** A stand-in for the Anthropic Messages API so tests never call Anthropic. */
export async function startFakeAnthropic(): Promise<FakeAnthropic> {
  const fake: FakeAnthropic = {
    url: "",
    requests: [],
    failWith: undefined,
    reply: () => "FAKE CLAUDE ANSWER [1]",
    close: async () => {},
  };
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const part of req) chunks.push(part);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    const header = (name: string) => {
      const value = req.headers[name];
      return typeof value === "string" ? value : undefined;
    };
    fake.requests.push({
      path: req.url ?? "",
      apiKey: header("x-api-key"),
      version: header("anthropic-version"),
      body,
    });
    const json = (status: number, payload: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    if (fake.failWith) {
      return json(fake.failWith.status, {
        type: "error",
        error: { type: "error", message: fake.failWith.message },
      });
    }
    if (req.url === "/v1/messages") {
      const messages = body.messages as { content: string }[];
      return json(200, {
        type: "message",
        role: "assistant",
        // A thinking block first: only the text block is the answer.
        content: [
          { type: "thinking", thinking: "hmm" },
          { type: "text", text: fake.reply(messages[0]?.content ?? "") },
        ],
        stop_reason: "end_turn",
        usage: { input_tokens: 11, output_tokens: 5 },
      });
    }
    json(404, { type: "error", error: { type: "not_found_error", message: "not found" } });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  fake.close = () => new Promise((resolve) => server.close(() => resolve()));
  return fake;
}
