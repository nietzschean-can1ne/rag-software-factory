import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { SpanStatusCode } from "@opentelemetry/api";
import { answerQuestion } from "./answer.ts";
import { HOST, MAX_QUESTION_LENGTH, type Settings } from "./config.ts";
import { AppError } from "./errors.ts";
import { withSpan } from "./telemetry.ts";

const MAX_BODY_BYTES = 10_000;
const page = readFileSync(new URL("../public/index.html", import.meta.url));

function send(res: ServerResponse, status: number, type: string, body: string | Buffer): void {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(body);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  send(res, status, "application/json; charset=utf-8", JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<string> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > MAX_BODY_BYTES) throw new AppError("That request is too large.", 413);
    parts.push(part);
  }
  return Buffer.concat(parts).toString("utf8");
}

/** Checks the untrusted request body and returns the cleaned-up question. */
function parseQuestion(raw: string): string {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new AppError('Send a JSON body like {"question": "..."}.', 400);
  }
  const question = (data as { question?: unknown } | null)?.question;
  if (typeof question !== "string" || question.trim() === "") {
    throw new AppError("Please type a question.", 400);
  }
  if (question.length > MAX_QUESTION_LENGTH) {
    throw new AppError(`Please keep your question under ${MAX_QUESTION_LENGTH} characters.`, 400);
  }
  return question.trim();
}

async function handleAsk(settings: Settings, req: IncomingMessage, res: ServerResponse) {
  await withSpan(
    "POST /api/ask",
    { "http.request.method": "POST", "http.route": "/api/ask" },
    async (span) => {
      let status = 200;
      try {
        const question = parseQuestion(await readBody(req));
        sendJson(res, 200, await answerQuestion(settings, question));
      } catch (error) {
        if (error instanceof AppError) {
          status = error.status;
          sendJson(res, status, { error: error.message });
        } else {
          status = 500;
          console.error(error);
          sendJson(res, status, { error: "Something went wrong. Please try again." });
        }
      }
      span.setAttribute("http.response.status_code", status);
      if (status >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
    },
  );
}

/** Only this computer's own names are accepted, so a web page cannot reach the server through a DNS-rebinding trick. */
function isLocalHost(hostHeader: string | undefined): boolean {
  try {
    const { hostname } = new URL(`http://${hostHeader ?? ""}`);
    return hostname === "127.0.0.1" || hostname === "localhost";
  } catch {
    return false;
  }
}

function routePath(url: string | undefined): string | undefined {
  try {
    return new URL(url ?? "/", "http://localhost").pathname;
  } catch {
    return undefined;
  }
}

export function createAppServer(settings: Settings): Server {
  return createServer((req, res) => {
    const path = routePath(req.url);
    if (path === undefined) return sendJson(res, 400, { error: "Bad request." });
    if (!isLocalHost(req.headers.host)) return sendJson(res, 403, { error: "Forbidden." });
    if (path === "/" && req.method === "GET")
      return send(res, 200, "text/html; charset=utf-8", page);
    if (path === "/api/health") {
      if (req.method !== "GET") return sendJson(res, 405, { error: "Use GET." });
      return sendJson(res, 200, { status: "ok" });
    }
    if (path === "/api/ask") {
      if (req.method !== "POST") return sendJson(res, 405, { error: "Use POST." });
      // A cross-site page cannot send JSON without a CORS preflight, which this server never approves.
      if (!req.headers["content-type"]?.startsWith("application/json")) {
        return sendJson(res, 415, { error: "Send Content-Type: application/json." });
      }
      return void handleAsk(settings, req, res);
    }
    sendJson(res, 404, { error: "Not found." });
  });
}

/** Starts listening on 127.0.0.1 (this computer only). Rejects with a readable message if the port is taken. */
export function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", (error: NodeJS.ErrnoException) => {
      reject(
        error.code === "EADDRINUSE"
          ? new Error(
              `Port ${port} is already in use. Pick another one, e.g. PORT=${port + 1} npm start`,
            )
          : error,
      );
    });
    server.listen(port, HOST, () => {
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : port);
    });
  });
}
