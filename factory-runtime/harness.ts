import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { trimOutput } from "../factory/gates.ts";
import { ollamaUrl, runAgent } from "./agent.ts";
import { appendAgentLog, saveAgentLog } from "./agent-log.ts";
import { runProcess } from "./process.ts";
import type { FactoryTree, Mapping } from "./spec.ts";
import type { HARNESS_TYPES } from "./support.ts";
import { type HarnessResult, parseHarnessOutput } from "./usage.ts";

export type HarnessType = (typeof HARNESS_TYPES)[number];

/** The agent program and model one worker runs with, after inheritance (SPEC.md section 4). */
export interface Harness {
  type: HarnessType;
  /** Empty means the program's own default model. */
  model: string;
  auth: { source: "secret"; secretName: string } | { source: "environment" } | null;
}

/** `model: <id>` alone means "this model on the runtime's default harness" (SPEC.md section 4). */
export const DEFAULT_HARNESS: HarnessType = "ollama";

/** The environment variable each program reads its key from. */
export const KEY_VARIABLES: Record<HarnessType, string[]> = {
  "claude-code": ["ANTHROPIC_API_KEY"],
  codex: ["CODEX_API_KEY", "OPENAI_API_KEY"],
  gemini: ["GEMINI_API_KEY"],
  ollama: [], // a local model: no key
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
  if (names.length === 0) return {};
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
 * The command line for one headless run. Every program prints JSON, so the token usage can be read
 * (see usage.ts). The prompt always goes on standard input, never on the
 * command line, so its text can never become command syntax. Flags checked against each program's
 * `--help`: Claude Code 2.1, Codex CLI 0.177, Gemini CLI 0.73.
 */
export function harnessCommand(harness: Harness, outputFile: string): [string, string[]] {
  const model = harness.model ? ["--model", harness.model] : [];
  switch (harness.type) {
    case "ollama":
      throw new Error("The ollama harness runs inside the factory (agent.ts); it has no command.");
    case "claude-code":
      // acceptEdits: may edit files, may not run shell commands. The runtime runs the checks.
      return [
        "claude",
        ["--print", "--permission-mode", "acceptEdits", "--output-format", "json", ...model],
      ];
    case "codex":
      // "-" reads the prompt from standard input.
      return [
        "codex",
        [
          "exec",
          "--sandbox",
          "workspace-write",
          "--json",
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
          "json",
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

/**
 * Gemini CLI settings written for one call and handed over through GEMINI_CLI_SYSTEM_SETTINGS_PATH,
 * which beats every other settings file. `general.maxAttempts` stops Gemini CLI retrying a
 * rate-limited request for half an hour (the default is 10 attempts); `model.maxSessionTurns` is
 * the stage's turn limit. See https://geminicli.com/docs/cli/settings/
 */
export function geminiSettings(maxTurns: number | undefined): string {
  return JSON.stringify({
    general: { maxAttempts: GEMINI_MAX_ATTEMPTS },
    ...(maxTurns === undefined ? {} : { model: { maxSessionTurns: maxTurns } }),
  });
}

const GEMINI_MAX_ATTEMPTS = 3;

export interface HarnessCall {
  harness: Harness;
  prompt: string;
  /** The worktree the agent works in. */
  cwd: string;
  /** The whole environment the program sees: scrubbed, plus its key. */
  env: NodeJS.ProcessEnv;
  /** The program is stopped, with its whole process tree, after this long. */
  timeoutMs: number;
  /** The most turns the program may take, for programs that have such a setting. */
  maxTurns?: number;
  /** Where the program's full standard output and standard error are appended (redacted). */
  logFile?: string;
  /** For the ollama loop: what its `run_tests` tool runs. */
  testCommand?: string;
  /** For the ollama loop: the stage may only look at files (no write_file, no run_tests). */
  readOnly?: boolean;
  /** For the ollama loop: the stage must save a file (see AgentOptions.mustWriteFile). */
  mustWriteFile?: boolean;
  /**
   * For the ollama loop: when the final answer fails `accepts`, send `ask` once as a follow-up in the
   * same conversation and use the new answer. Other programs ignore it.
   */
  repair?: { accepts: (answer: string) => boolean; ask: string };
  /** For the ollama loop: problems in the stage's result to hand back to the model (see AgentOptions.finalCheck). */
  finalCheck?: () => Promise<string | null>;
}

/**
 * Runs one harness call and returns the agent's final message, alone or with its token usage.
 * Tests replace this.
 */
export type RunHarness = (call: HarnessCall) => Promise<string | HarnessResult>;

/** Used when a stage names no time limit. */
export const DEFAULT_TIMEOUT_MINUTES = 15;

/** A model call failed because a free-tier or paid quota is used up. Not the same as a bug. */
export class RateLimitError extends Error {
  /** The program's own output, for the run log. It can hold a stack trace; the issue never shows it. */
  readonly detail: string;
  /** A per-minute limit, which clears by itself in under a minute, so a short wait and retry can work. */
  readonly clearsSoon: boolean;
  constructor(message: string, detail: string, clearsSoon: boolean) {
    super(message);
    this.name = "RateLimitError";
    this.detail = detail;
    this.clearsSoon = clearsSoon;
  }
}

const QUOTA_ERROR =
  /\b429\b|rate.?limit|too many requests|resource_exhausted|quota exceeded|exceeded your current quota/i;

/** True when the program's failure output says a quota or rate limit stopped it. */
export function isQuotaError(output: string): boolean {
  return QUOTA_ERROR.test(output);
}

/**
 * A short plain sentence for a quota failure: which limit, which model, what to do. Reads what the
 * provider usually names ("generate_content_free_tier_input_token_count, limit: 250000 (input
 * tokens per minute)"); anything it cannot find is left out.
 */
export function quotaMessage(harness: Harness, output: string): string {
  const metric = /\b(generate_content\w+|\w+_token_count)\b/.exec(output)?.[1];
  const limit = /\blimit:\s*([\d,]+)/i.exec(output)?.[1];
  const unit = /\(([^()]*\bper (?:minute|day|second)[^()]*)\)/i.exec(output)?.[1];
  const which = [
    unit,
    limit ? `limit ${Number(limit.replaceAll(",", "")).toLocaleString("en-US")}` : "",
    metric,
  ]
    .filter(Boolean)
    .join(", ");
  const key =
    harness.type === "gemini"
      ? "use a key from another Google Cloud project"
      : "use another API key";
  return `Quota reached on ${harness.model || `the default ${harness.type} model`}${which ? ` (${which})` : ""}. Try again later or ${key}.`;
}

/** The model service itself is down or overloaded (HTTP 503), which no wait inside one run fixes. */
export class ModelUnavailableError extends Error {
  /** The program's own output, for the run log. */
  readonly detail: string;
  /** The models that were tried, in order. */
  readonly models: string[];
  constructor(message: string, detail: string, models: string[]) {
    super(message);
    this.name = "ModelUnavailableError";
    this.detail = detail;
    this.models = models;
  }
}

/**
 * One failed model call as Gemini CLI prints it while it retries on its own, for example
 * "Attempt 1 failed with status 503. Retrying with backoff... _ApiError: ... UNAVAILABLE" or
 * "Attempt 2 failed. Retrying with backoff... Error: exception TypeError: fetch failed sending request".
 */
const UNAVAILABLE_ATTEMPT =
  /^.*Attempt \d+ failed.*(?:\b503\b|UNAVAILABLE|overloaded|high demand|fetch failed).*$/gim;

/** How many such failed calls end a run early, instead of waiting for the stage's time limit. */
export const UNAVAILABLE_LIMIT = 3;

/** How many failed model calls the output shows (503, UNAVAILABLE, overloaded or fetch failed). */
export function countUnavailable(output: string): number {
  return output.match(UNAVAILABLE_ATTEMPT)?.length ?? 0;
}

/** "Gemini was unavailable (503) for model X; try again later." or for models X and Y. */
export function unavailableMessage(harness: Harness, models: string[]): string {
  const names: Record<HarnessType, string> = {
    gemini: "Gemini",
    "claude-code": "Claude",
    codex: "Codex",
    ollama: "Ollama",
  };
  const list = models.map((m) => m || `the default ${harness.type} model`);
  const which = list.length > 1 ? `models ${list.join(" and ")}` : `model ${list[0]}`;
  return `${names[harness.type]} was unavailable (503) for ${which}; try again later.`;
}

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
      // A quota error is retried only when it is a per-minute limit; a daily limit will not clear.
      const retryable =
        error instanceof ModelUnavailableError
          ? false
          : error instanceof RateLimitError
            ? error.clearsSoon
            : isTemporaryError(message);
      if (retry >= waits.length || !retryable) throw error;
      await sleep(waits[retry] as number);
    }
  }
}

const runHarnessOnce: RunHarness = async (call) => {
  const outDir = mkdtempSync(join(tmpdir(), "factory-harness-"));
  const outputFile = join(outDir, "last-message.txt");
  const [command, args] = harnessCommand(call.harness, outputFile);
  const env = harnessEnv(call.harness, call.env);
  if (call.harness.type === "gemini") {
    const settings = join(outDir, "settings.json");
    writeFileSync(settings, geminiSettings(call.maxTurns));
    env.GEMINI_CLI_SYSTEM_SETTINGS_PATH = settings;
  }
  // On Windows the programs are .cmd files, which only start through a shell. Every argument is a
  // fixed string or a checked model name or path, and is quoted.
  const windows = process.platform === "win32";
  try {
    const result = await runProcess(command, windows ? args.map((arg) => `"${arg}"`) : args, {
      cwd: call.cwd,
      env,
      input: call.prompt,
      timeoutMs: call.timeoutMs,
      shell: windows,
      stopWhen: (out, err) => countUnavailable(`${out}\n${err}`) >= UNAVAILABLE_LIMIT,
    }).catch((error: Error) => {
      throw new Error(
        `Could not start "${command}" (${error.message}). Is the ${call.harness.type} program installed?`,
      );
    });
    // Saved before anything can throw, so a stopped or failed run still leaves its output behind.
    if (call.logFile) {
      const secrets = KEY_VARIABLES[call.harness.type].map((name) => call.env[name] ?? "");
      const ended = result.stopped
        ? "stopped: model unavailable"
        : result.timedOut
          ? "timed out"
          : `exit code ${result.code}`;
      saveAgentLog(
        call.logFile,
        `${call.harness.type} call at ${new Date().toISOString()}, ${ended}`,
        result,
        secrets,
      );
    }
    const failedCalls = countUnavailable(`${result.stdout}\n${result.stderr}`);
    if (result.stopped || (result.timedOut && failedCalls > 0)) {
      throw new ModelUnavailableError(
        unavailableMessage(call.harness, [call.harness.model]),
        trimOutput(`${result.stderr}\n${result.stdout}`),
        [call.harness.model],
      );
    }
    if (result.timedOut) {
      const minutes = Number((call.timeoutMs / 60_000).toFixed(2));
      throw new Error(
        `The ${call.harness.type} program timed out after ${minutes} minutes and was stopped.`,
      );
    }
    const parsed = parseHarnessOutput(call.harness.type, result.stdout);
    if (result.code === 0) {
      if (call.harness.type === "codex") {
        try {
          parsed.message = readFileSync(outputFile, "utf8");
        } catch {
          // Codex did not write a final message; its events are all there is.
          parsed.message = result.stdout;
        }
      }
      return { message: parsed.message.trim(), usage: parsed.usage };
    }
    const output = `${result.stderr}\n${result.stdout}`;
    if (isQuotaError(output)) {
      throw new RateLimitError(
        quotaMessage(call.harness, output),
        trimOutput(output),
        /per minute|\bRPM\b|\bTPM\b/i.test(output) && !/per day|\bRPD\b/i.test(output),
      );
    }
    if (failedCalls > 0) {
      throw new ModelUnavailableError(
        unavailableMessage(call.harness, [call.harness.model]),
        trimOutput(output),
        [call.harness.model],
      );
    }
    if (call.harness.type === "gemini" && result.code === 53) {
      throw new Error(
        `The gemini program stopped after reaching its limit of ${call.maxTurns ?? "?"} turns.`,
      );
    }
    throw new Error(
      `${call.harness.type} exited with code ${result.code}:\n${trimOutput(result.stderr || result.stdout)}`,
    );
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
};

/**
 * The ollama harness is the factory's own loop (agent.ts), not a program, so there is no process to
 * start and no output to parse: each turn is written to the stage's agent log as it happens.
 */
const runOllama: RunHarness = async (call) => {
  const log = (line: string) => call.logFile && appendAgentLog(call.logFile, line);
  log(`--- ollama call at ${new Date().toISOString()} ---`);
  try {
    return await runAgent({
      host: ollamaUrl(call.env.OLLAMA_HOST),
      model: call.harness.model,
      prompt: call.prompt,
      cwd: call.cwd,
      env: call.env,
      maxTurns: call.maxTurns,
      timeoutMs: call.timeoutMs,
      log,
      repair: call.repair,
      finalCheck: call.finalCheck,
      testCommand: call.testCommand,
      readOnly: call.readOnly,
      mustWriteFile: call.mustWriteFile,
    });
  } catch (error) {
    log(`agent failed: ${error instanceof Error ? error.message : String(error)}`);
    throw error;
  }
};

export const runHarness: RunHarness = (call) =>
  call.harness.type === "ollama" ? runOllama(call) : retryTemporary(() => runHarnessOnce(call));
