import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { trimOutput } from "../factory/gates.ts";
import type { FactoryTree, Mapping } from "./spec.ts";
import type { HARNESS_TYPES } from "./support.ts";

export type HarnessType = (typeof HARNESS_TYPES)[number];

/** The agent program and model one worker runs with, after inheritance (SPEC.md section 4). */
export interface Harness {
  type: HarnessType;
  /** Empty means the program's own default model. */
  model: string;
  auth: { source: "secret"; secretName: string } | { source: "environment" } | null;
}

/** `model: <id>` alone means "this model on the runtime's default harness" (SPEC.md section 4). */
export const DEFAULT_HARNESS: HarnessType = "gemini";

/** The environment variable each program reads its key from. */
export const KEY_VARIABLES: Record<HarnessType, string[]> = {
  "claude-code": ["ANTHROPIC_API_KEY"],
  codex: ["CODEX_API_KEY", "OPENAI_API_KEY"],
  gemini: ["GEMINI_API_KEY"],
};

function isMapping(value: unknown): value is Mapping {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function applyLevel(base: Harness | null, level: Mapping): Harness | null {
  if (typeof level.model === "string") {
    return { type: DEFAULT_HARNESS, model: level.model, auth: null };
  }
  const harness = level.harness;
  if (!isMapping(harness)) return base;
  const merged: Harness = base ? { ...base } : { type: DEFAULT_HARNESS, model: "", auth: null };
  // null means "inherit" for type and model; for auth, null clears the inherited value.
  if (typeof harness.type === "string") merged.type = harness.type as HarnessType;
  if (typeof harness.model === "string") merged.model = harness.model;
  if (harness.auth === null) merged.auth = null;
  else if (isMapping(harness.auth)) merged.auth = harness.auth as Harness["auth"];
  return merged;
}

/** Resolves a worker's harness: workerDefaults, then the worker's own fields. */
export function resolveHarness(tree: FactoryTree, workerName: string): Harness {
  const defaults = isMapping(tree.factory.workerDefaults) ? tree.factory.workerDefaults : {};
  const worker = tree.workers.get(workerName)?.fields ?? {};
  const harness = applyLevel(applyLevel(null, defaults), worker);
  if (!harness) throw new Error(`Worker "${workerName}" has no harness or model`);
  return harness;
}

/** The variables that carry the harness's key, read from `env`. Throws when the key is missing. */
export function credentialEnv(harness: Harness, env: NodeJS.ProcessEnv): Record<string, string> {
  const names = KEY_VARIABLES[harness.type];
  if (harness.auth?.source === "secret") {
    const value = env[harness.auth.secretName];
    if (!value) {
      throw new Error(
        `The ${harness.type} harness needs the secret ${harness.auth.secretName}, but it is not set. Add it to your .env file, or to the repository's GitHub Actions secrets.`,
      );
    }
    return Object.fromEntries(names.map((name) => [name, value]));
  }
  const found = Object.fromEntries(
    names.filter((name) => env[name]).map((name) => [name, env[name] as string]),
  );
  if (Object.keys(found).length === 0) {
    throw new Error(`The ${harness.type} harness needs one of ${names.join(", ")} to be set.`);
  }
  return found;
}

/**
 * The command line for one headless run. The prompt always goes on standard input, never on the
 * command line, so its text can never become command syntax. Flags checked against each program's
 * `--help`: Claude Code 2.1, Codex CLI 0.177, Gemini CLI 0.73.
 */
export function harnessCommand(harness: Harness, outputFile: string): [string, string[]] {
  const model = harness.model ? ["--model", harness.model] : [];
  switch (harness.type) {
    case "claude-code":
      // acceptEdits: may edit files, may not run shell commands. The runtime runs the checks.
      return [
        "claude",
        ["--print", "--permission-mode", "acceptEdits", "--output-format", "text", ...model],
      ];
    case "codex":
      // "-" reads the prompt from standard input.
      return [
        "codex",
        [
          "exec",
          "--sandbox",
          "workspace-write",
          "--output-last-message",
          outputFile,
          ...model,
          "-",
        ],
      ];
    case "gemini":
      // --prompt is appended to standard input and makes the run headless.
      return [
        "gemini",
        [
          "--approval-mode",
          "auto_edit",
          "--output-format",
          "text",
          ...model,
          "--prompt",
          "Follow the instructions given on standard input.",
        ],
      ];
  }
}

/**
 * The environment the program is started with: `env` plus, for Gemini CLI only, the setting that
 * trusts the working folder. Without it a headless run in a folder it has not seen exits with code
 * 55 and drops the approval mode to "default". The worktree is a throwaway copy the factory made.
 * See https://geminicli.com/docs/cli/trusted-folders/#headless-and-automated-environments
 */
export function harnessEnv(harness: Harness, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return harness.type === "gemini" ? { ...env, GEMINI_CLI_TRUST_WORKSPACE: "true" } : env;
}

export interface HarnessCall {
  harness: Harness;
  prompt: string;
  /** The worktree the agent works in. */
  cwd: string;
  /** The whole environment the program sees: scrubbed, plus its key. */
  env: NodeJS.ProcessEnv;
}

/** Runs one harness call and returns the agent's final message. Tests replace this. */
export type RunHarness = (call: HarnessCall) => Promise<string>;

const HARNESS_TIMEOUT_MS = 20 * 60_000;

/**
 * True for errors that usually go away by themselves: the model service says "too many requests"
 * (HTTP 429, status 429) or the network dropped. Anything else (a bad key, a crash) is not retried.
 */
export function isTemporaryError(message: string): boolean {
  return /\b429\b|rate.?limit|too many requests|resource_exhausted|quota exceeded|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|socket hang up|fetch failed|network error/i.test(
    message,
  );
}

/** How many extra tries a temporary error gets, and how long to wait before each one. */
export const TEMPORARY_RETRY_WAITS_MS = [5_000, 20_000];

/**
 * Runs `call`; when it fails with a temporary error, waits and tries again, up to two more times.
 * This is the only place model calls are retried: every worker call goes through `runHarness`.
 */
export async function retryTemporary<T>(
  call: () => Promise<T>,
  options: { waitsMs?: number[]; sleep?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  const waits = options.waitsMs ?? TEMPORARY_RETRY_WAITS_MS;
  const sleep = options.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let retry = 0; ; retry++) {
    try {
      return await call();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (retry >= waits.length || !isTemporaryError(message)) throw error;
      await sleep(waits[retry] as number);
    }
  }
}

const runHarnessOnce: RunHarness = (call) => {
  const outDir = mkdtempSync(join(tmpdir(), "factory-harness-"));
  const outputFile = join(outDir, "last-message.txt");
  const [command, args] = harnessCommand(call.harness, outputFile);
  // On Windows the programs are .cmd files, which only start through a shell. Every argument is a
  // fixed string or a checked model name or path, and is quoted.
  const windows = process.platform === "win32";
  return new Promise<string>((resolve, reject) => {
    const child = spawn(command, windows ? args.map((arg) => `"${arg}"`) : args, {
      cwd: call.cwd,
      env: harnessEnv(call.harness, call.env),
      shell: windows,
      stdio: ["pipe", "pipe", "pipe"],
      timeout: HARNESS_TIMEOUT_MS,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (part) => {
      stdout += part;
    });
    child.stderr.on("data", (part) => {
      stderr += part;
    });
    child.on("error", (error) => {
      rmSync(outDir, { recursive: true, force: true });
      reject(
        new Error(
          `Could not start "${command}" (${error.message}). Is the ${call.harness.type} program installed?`,
        ),
      );
    });
    child.on("close", (code) => {
      let message = stdout;
      if (call.harness.type === "codex") {
        try {
          message = readFileSync(outputFile, "utf8");
        } catch {
          // Codex did not write a final message; fall back to its standard output.
        }
      }
      rmSync(outDir, { recursive: true, force: true });
      if (code === 0) resolve(message.trim());
      else
        reject(new Error(`${call.harness.type} exited with code ${code}:\n${trimOutput(stderr)}`));
    });
    child.stdin.end(call.prompt);
  });
};

export const runHarness: RunHarness = (call) => retryTemporary(() => runHarnessOnce(call));
