import { type ChildProcess, spawn } from "node:child_process";
import { createServer } from "node:net";

export const projectRoot = new URL("../../", import.meta.url).pathname.replace(
  /^\/([A-Za-z]:)/,
  "$1",
);

/** Environment for a spawned app process: never inherits the developer's own settings. */
export function appEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      /^(OTEL_|OLLAMA_|GEMINI_|OPENAI_|XAI_|ANTHROPIC_|LANGFUSE_|LLM_|EMBED_PROVIDER$|MODEL_PROVIDER$|PORT$|DOCS_DIR$|DB_PATH$|TRACE_CONTENT$|NO_OPEN$)/.test(
        key,
      )
    )
      delete env[key];
  }
  return { ...env, CI: "1", ...extra };
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs `node <args>` in the project folder and waits for it to finish. */
export function runNode(args: string[], env: NodeJS.ProcessEnv): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: projectRoot, env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d;
    });
    child.stderr.on("data", (d) => {
      stderr += d;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const port = (probe.address() as { port: number }).port;
      probe.close(() => resolve(port));
    });
  });
}

/** Starts `src/start.ts` (what `npm start` runs after building) and resolves once it prints its URL. */
export function startApp(env: NodeJS.ProcessEnv): Promise<{ child: ChildProcess; url: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["src/start.ts"], { cwd: projectRoot, env });
    let output = "";
    const onData = (d: Buffer) => {
      output += d;
      const match = output.match(/running at (http:\/\/\S+)/);
      if (match?.[1]) resolve({ child, url: match[1] });
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", (d) => {
      output += d;
    });
    child.on("close", (code) =>
      reject(new Error(`app exited (${code}) before starting:\n${output}`)),
    );
  });
}
