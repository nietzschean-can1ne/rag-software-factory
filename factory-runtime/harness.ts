import { ollamaUrl, runAgent } from "./agent.ts";
import { appendAgentLog } from "./agent-log.ts";
import { runClaudeCode } from "./claude-code-agent.ts";
import { claudeCodeSettings, type FactoryAgent } from "./extensions/factory-agent.ts";
import type { FactoryTree, Mapping } from "./spec.ts";
import type { HARNESS_TYPES } from "./support.ts";
import type { HarnessResult } from "./usage.ts";

export type HarnessType = (typeof HARNESS_TYPES)[number];

/** The harness and model one worker runs with, after inheritance (SPEC.md section 4). */
export interface Harness {
  type: HarnessType;
  /** Empty means no model is named. */
  model: string;
  /** Claude Code only: the `--effort` level. */
  effort?: string;
  /** Our own loop only: the company whose model it talks to (FACTORY_AGENT: gemini, openai or grok). Unset means Ollama. */
  provider?: string;
  auth: { source: "secret"; secretName: string } | { source: "environment" } | null;
}

/** `model: <id>` alone means "this model on the runtime's default harness" (SPEC.md section 4). */
export const DEFAULT_HARNESS: HarnessType = "ollama";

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
export function resolveHarness(
  tree: FactoryTree,
  workerName: string,
  agent: FactoryAgent = "ollama",
): Harness {
  const defaults = isMapping(tree.factory.workerDefaults) ? tree.factory.workerDefaults : {};
  const worker = tree.workers.get(workerName)?.fields ?? {};
  const harness = applyLevel(applyLevel(null, defaults), worker);
  if (!harness) throw new Error(`Worker "${workerName}" has no harness or model`);
  // FACTORY_AGENT: the file's Ollama model is the default; the other agents replace it.
  if (agent === "claude") {
    return { type: "claude-code", ...claudeCodeSettings(defaults), auth: null };
  }
  if (agent !== "ollama") return { ...harness, model: "", provider: agent };
  return harness;
}

export interface HarnessCall {
  harness: Harness;
  prompt: string;
  /** The worktree the agent works in. */
  cwd: string;
  /** The whole environment the loop sees: scrubbed. */
  env: NodeJS.ProcessEnv;
  /** The loop stops after this long. */
  timeoutMs: number;
  /** Claude Code only: continue this session instead of starting one (the prompt is then the follow-up message). */
  resumeSession?: string;
  /** The most turns the model may take. */
  maxTurns?: number;
  /** Where each turn is appended (redacted). */
  logFile?: string;
  /** What the `run_tests` tool runs. */
  testCommand?: string;
  /** Run before `testCommand` (extensions/auto-format.ts). */
  formatCommand?: string;
  /** The stage may only look at files (no write_file, no run_tests). */
  readOnly?: boolean;
  /** For the ollama loop: the stage must save a file (see AgentOptions.mustWriteFile). */
  mustWriteFile?: boolean;
  /**
   * When the final answer fails `accepts`, send `ask` once as a follow-up in the
   * same conversation and use the new answer.
   */
  repair?: { accepts: (answer: string) => boolean; ask: string };
  /** Problems in the stage's result to hand back to the model (see AgentOptions.finalCheck). */
  finalCheck?: () => Promise<string | null>;
}

/**
 * Runs one harness call and returns the agent's final message, alone or with its token usage.
 * Tests replace this.
 */
export type RunHarness = (call: HarnessCall) => Promise<string | HarnessResult>;

/** Used when a stage names no time limit. */
export const DEFAULT_TIMEOUT_MINUTES = 15;

/**
 * The harness is the factory's own loop (agent.ts) talking to a local Ollama model, not a program,
 * so there is no process to start and no output to parse: each turn is written to the stage's agent
 * log as it happens.
 */
const runOllama: RunHarness = async (call) => {
  const log = (line: string) => call.logFile && appendAgentLog(call.logFile, line);
  // Until the provider option of the loop (providers.ts) is merged, the loop talks to Ollama only.
  // After it: pass `provider: call.harness.provider` to runAgent below and delete this check.
  if (call.harness.provider) {
    throw new Error(
      `FACTORY_AGENT=${call.harness.provider} is not available yet: this loop only runs Ollama. Use claude or ollama.`,
    );
  }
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
      formatCommand: call.formatCommand,
      readOnly: call.readOnly,
      mustWriteFile: call.mustWriteFile,
    });
  } catch (error) {
    log(`agent failed: ${error instanceof Error ? error.message : String(error)}`);
    throw error;
  }
};

/** Starts the harness the stage was given: Claude Code or the Ollama loop. */
export const runHarness: RunHarness = (call) =>
  call.harness.type === "claude-code" ? runClaudeCode(call) : runOllama(call);
