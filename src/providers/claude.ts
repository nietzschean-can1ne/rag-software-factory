import { type ChildProcess, spawn } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type { Settings } from "../config.ts";
import { AppError } from "../errors.ts";
import { definedAttributes, type LlmProvider, num, REQUEST_TIMEOUT_MS } from "./types.ts";

// Claude Code's headless mode: https://code.claude.com/docs/en/headless (`-p`, `--output-format json`,
// `--tools ""` for no tools). The model id is from https://platform.claude.com/docs/en/about-claude/models.
const CHAT_MODEL = "claude-opus-5-5";
const COMMAND = "claude";
const PROBE_TIMEOUT_MS = 30_000;
const MAX_STDERR_CHARS = 4096;
const MODEL_NAME = /^[A-Za-z0-9._:/-]+$/;

/** Both would make Claude Code bill per token on an API (application programming interface) account instead of using the subscription. */
const BILLING_VARIABLES = new Set(["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"]);

/** One plain line for every way `claude` can be unusable. Names the other choices. */
const UNAVAILABLE =
  "Claude is not available: install Claude Code and sign in with `claude` (it uses your Claude subscription), " +
  "or set LLM_PROVIDER to ollama, gemini, openai or grok in .env.";

/** Verified `claude` executable paths in this process so every question does not re-probe `--version`. */
const verifiedBinaries = new Set<string>();

/** Reads an environment variable case-insensitively (Windows often mixes `Path` and `PATH`). */
function findEnvValue(env: NodeJS.ProcessEnv, target: string): string | undefined {
  const upper = target.toUpperCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === upper && value !== undefined) return value;
  }
  return undefined;
}

/** The environment the `claude` child process gets: the parent's, without the two variables that switch it to per-token billing. */
export function claudeEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => !BILLING_VARIABLES.has(key.toUpperCase())),
  );
}

interface ResolvedCommand {
  path: string;
  isBatch: boolean;
}

function isRegularFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/** Finds `claude` on `PATH` (including Windows `.exe` / `.cmd` / `.bat` shims) without invoking a shell search. */
function resolveClaudeCommand(env: NodeJS.ProcessEnv): ResolvedCommand | undefined {
  const pathValue = findEnvValue(env, "PATH") ?? "";
  const dirs = pathValue
    .split(delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);

  if (process.platform === "win32") {
    for (const dir of dirs) {
      for (const ext of [".exe", ".cmd", ".bat"] as const) {
        const candidate = join(dir, `${COMMAND}${ext}`);
        if (existsSync(candidate) && isRegularFile(candidate)) {
          return { path: candidate, isBatch: ext !== ".exe" };
        }
      }
    }
    return undefined;
  }

  for (const dir of dirs) {
    const candidate = join(dir, COMMAND);
    if (!isRegularFile(candidate)) continue;
    try {
      accessSync(candidate, constants.X_OK);
      return { path: candidate, isBatch: false };
    } catch {
      // Not executable; keep searching PATH.
    }
  }
  return undefined;
}

/** Terminates a timed-out child process (and its process tree on Windows when launched through `cmd.exe`). */
function terminateChild(child: ChildProcess): void {
  if (process.platform === "win32" && child.pid !== undefined) {
    const killer = spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
      stdio: "ignore",
      windowsHide: true,
    });
    killer.on("error", () => {});
  }
  child.kill();
}

function sanitizeExcerpt(text: string): string {
  const cleaned = text
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > 300 ? cleaned.slice(-300) : cleaned;
}

interface SpawnOutput {
  stdout: string;
  stderr: string;
  code: number | null;
  signal: NodeJS.Signals | null;
}

function runClaudeProcess(
  resolved: ResolvedCommand,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  stdinText?: string,
): Promise<SpawnOutput> {
  return new Promise((resolve, reject) => {
    let child: ChildProcess;
    if (resolved.isBatch) {
      // Batch shims (.cmd/.bat) cannot be executed directly by CreateProcessW on Windows.
      // Reject characters that cmd.exe treats specially inside quotes before wrapping the command line.
      if (/["%\r\n]/.test(resolved.path)) {
        reject(new AppError(UNAVAILABLE, 503));
        return;
      }
      const comSpec = findEnvValue(env, "COMSPEC") ?? "cmd.exe";
      const formattedArgs = args.map((arg) => (arg === "" ? '""' : arg)).join(" ");
      const cmdLine = `"${resolved.path}"${formattedArgs ? ` ${formattedArgs}` : ""}`;
      child = spawn(comSpec, ["/d", "/s", "/c", `"${cmdLine}"`], {
        cwd: tmpdir(),
        env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsVerbatimArguments: true,
        windowsHide: true,
      });
    } else {
      child = spawn(resolved.path, args, {
        cwd: tmpdir(),
        env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    }

    let settled = false;
    let stdout = "";
    let stderr = "";

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.stdout?.destroy();
      child.stderr?.destroy();
      terminateChild(child);
      reject(
        new AppError("Claude Code timed out before returning an answer. Please try again.", 503),
      );
    }, timeoutMs);

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    // Always drain stderr so the child can never deadlock on a full operating-system pipe buffer.
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
      if (stderr.length > MAX_STDERR_CHARS) stderr = stderr.slice(-MAX_STDERR_CHARS);
    });
    child.on("error", () => finish(() => reject(new AppError(UNAVAILABLE, 503))));
    child.on("close", (code, signal) => finish(() => resolve({ stdout, stderr, code, signal })));
    child.stdin?.on("error", () => {});
    if (stdinText !== undefined) {
      child.stdin?.end(stdinText);
    } else {
      child.stdin?.end();
    }
  });
}

interface ClaudeResult {
  result?: unknown;
  is_error?: boolean;
  subtype?: string;
  usage?: { input_tokens?: number; output_tokens?: number };
}

/**
 * Claude, run through Claude Code on the user's own Claude subscription (never the API). The prompt goes in on
 * standard input (long prompts do not fit on a command line) and the answer comes back as one JSON (JavaScript
 * Object Notation) result. Answers only: Claude has no embedding model, so `EMBED_PROVIDER` names another provider.
 * Needs no key.
 */
export function createClaude(settings: Settings, timeoutMs = REQUEST_TIMEOUT_MS): LlmProvider {
  const chatModel = settings.model ?? CHAT_MODEL;
  // No tools, no saved session, no slash commands: the answer must come only from the prompt.
  const args = [
    "-p",
    "--output-format",
    "json",
    "--model",
    chatModel,
    "--tools",
    "",
    "--disable-slash-commands",
    "--no-session-persistence",
  ];

  function validateModel(): void {
    if (!MODEL_NAME.test(chatModel)) {
      throw new AppError(
        `LLM_MODEL contains unsupported characters for Claude Code: "${chatModel}".`,
        503,
      );
    }
  }

  return {
    name: "claude",
    chatModel,

    async assertReady() {
      validateModel();
      const env = claudeEnv(process.env);
      const resolved = resolveClaudeCommand(env);
      if (!resolved) throw new AppError(UNAVAILABLE, 503);
      if (verifiedBinaries.has(resolved.path)) return;
      try {
        const probe = await runClaudeProcess(resolved, ["--version"], env, PROBE_TIMEOUT_MS);
        if (probe.signal || probe.code !== 0) throw new AppError(UNAVAILABLE, 503);
        verifiedBinaries.add(resolved.path);
      } catch (error) {
        if (error instanceof AppError) throw new AppError(UNAVAILABLE, 503);
        throw error;
      }
    },

    async generate(prompt) {
      validateModel();
      const env = claudeEnv(process.env);
      const resolved = resolveClaudeCommand(env);
      if (!resolved) throw new AppError(UNAVAILABLE, 503);

      const { stdout, stderr, code, signal } = await runClaudeProcess(
        resolved,
        args,
        env,
        timeoutMs,
        prompt,
      );
      if (signal) {
        throw new AppError(
          `Claude Code stopped unexpectedly (signal ${signal}). Please try again.`,
          503,
        );
      }
      let payload: ClaudeResult;
      try {
        payload = JSON.parse(stdout) as ClaudeResult;
      } catch {
        if (code !== 0) {
          if (/log ?in|authenticat|credential/i.test(stderr)) {
            throw new AppError(UNAVAILABLE, 503);
          }
          const excerpt = sanitizeExcerpt(stderr);
          throw new AppError(
            excerpt
              ? `Claude Code failed (exit ${code}): ${excerpt}`
              : `Claude Code failed (exit ${code}).`,
            502,
          );
        }
        throw new AppError("Claude Code returned an unexpected response.", 502);
      }
      const text = typeof payload.result === "string" ? payload.result : "";
      if (payload.is_error || !text) {
        // Claude Code reports every failure as an error result; "Not logged in" is the one we can name.
        if (!text || /log ?in|authenticat|credential/i.test(text)) {
          throw new AppError(UNAVAILABLE, 503);
        }
        throw new AppError(`Claude Code returned an error: ${text.slice(0, 300)}`, 502);
      }
      return {
        text,
        attributes: definedAttributes({
          "gen_ai.usage.input_tokens": num(payload.usage?.input_tokens),
          "gen_ai.usage.output_tokens": num(payload.usage?.output_tokens),
        }),
      };
    },
  };
}
