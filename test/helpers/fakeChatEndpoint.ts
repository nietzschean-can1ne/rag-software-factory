import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/** One scripted answer: an HTTP status and, for 200, the message the model "wrote". */
export interface ChatStep {
  status?: number;
  content?: string;
  toolCalls?: { name: string; arguments: Record<string, unknown> }[];
  /** Sent as `retry-after` (seconds). */
  retryAfter?: number;
}

export interface FakeChatEndpoint {
  /** Base address to pass as `baseUrl`; the loop adds /chat/completions. */
  url: string;
  requests: { path: string; authorization: string | undefined; body: Record<string, unknown> }[];
  close: () => Promise<void>;
}

/**
 * A stand-in for an OpenAI-compatible chat completions endpoint (Gemini, OpenAI, Grok). Answers the
 * scripted steps in order; the last step repeats. Never contacts the internet.
 */
export async function startFakeChatEndpoint(steps: ChatStep[]): Promise<FakeChatEndpoint> {
  const fake: FakeChatEndpoint = { url: "", requests: [], close: async () => {} };
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const part of req) chunks.push(part);
    fake.requests.push({
      path: req.url ?? "",
      authorization: req.headers.authorization,
      body: JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"),
    });
    const step = steps[Math.min(fake.requests.length - 1, steps.length - 1)] ?? {};
    const status = step.status ?? 200;
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (step.retryAfter !== undefined) headers["retry-after"] = String(step.retryAfter);
    res.writeHead(status, headers);
    if (status !== 200) return res.end(JSON.stringify({ error: { message: "slow down" } }));
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              role: "assistant",
              content: step.content ?? null,
              tool_calls: step.toolCalls?.map((call, i) => ({
                id: `call_${i}`,
                type: "function",
                function: { name: call.name, arguments: JSON.stringify(call.arguments) },
              })),
            },
          },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 20 },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  fake.close = () => new Promise((resolve) => server.close(() => resolve()));
  return fake;
}
