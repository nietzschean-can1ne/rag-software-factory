import { spawn } from "node:child_process";
import { AgentError } from "./agent.ts";
import { appendAgentLog, tailLines } from "./agent-log.ts";
import { MAX_REPAIRS } from "./extensions/compile-gate.ts";
import { VERIFY_COMMAND } from "./extensions/verify-gate.ts";
import type { HarnessCall } from "./harness.ts";
import type { HarnessResult, TokenUsage } from "./usage.ts";

/**
 * The factory's other way to run a stage: Claude Code (the `claude` program, in print mode, `-p`)
 * signed in with your own Claude subscription (decision: docs/design/factory.md).
 *
 * Why there is no per-token bill: Claude Code can sign in with a subscription (a monthly plan) or
 * with an API (application programming interface) key, which is billed per token. This file only
 * ever uses the sign-in: it removes ANTHROPIC_API_KEY and ANTHROPIC_AUTH_TOKEN from the
 * environment of the `claude` process, so it cannot fall back to a key, and it never passes
 * `--bare` (which would skip the sign-in and read a key).
 *
 * The factory still decides everything that matters. This runs one stage with the same prompt the
 * Ollama loop gets; the stage's checks (stage.ts) run afterwards, and the factory itself commits,
 * pushes and opens the pull request. Some of the Ollama loop's guards exist only because a small
 * model needs them, and they do not apply here: read-before-edit.ts, edit-cycle-guard.ts,
 * repeated-call-nudge.ts and the syntax gate on each edit (syntax-gate.ts) run inside agent.ts only.
 * Claude Code has its own read-before-edit rule and edits whole files reliably.
 */

/** Removed from the environment of `claude`: these would switch it from the subscription to per-token billing. */
export const REMOVED_ENV_VARS = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"] as const;

/** Reasoning effort levels that `claude --effort` accepts. */
export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;

const READ_TOOLS = ["Read", "Glob", "Grep"];

/** A copy of `env` without the variables that would make Claude Code bill per token. */
export function claudeEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    // Windows variable names are not case sensitive, so compare in upper case.
    if (!(REMOVED_ENV_VARS as readonly string[]).includes(key.toUpperCase())) clean[key] = value;
  }
  return clean;
}

/**
 * The tools a stage may use. A read-only stage (triage, handoff) can only look at files. Others
 * may also edit and write files, and run (Bash) only the commands the factory already allows:
 * the stage's test command, verify and the formatter. There is no web access and no git.
 */
export function claudeTools(call: {
  readOnly?: boolean;
  testCommand?: string;
  formatCommand?: string;
}): { tools: string[]; allowed: string[] } {
  if (call.readOnly) return { tools: READ_TOOLS, allowed: READ_TOOLS };
  const commands = [...new Set([call.testCommand, VERIFY_COMMAND, call.formatCommand])].filter(
    (command): command is string => Boolean(command),
  );
  return {
    tools: [...READ_TOOLS, "Edit", "Write", "Bash"],
    allowed: [...READ_TOOLS, "Edit", "Write", ...commands.map((command) => `Bash(${command})`)],
  };
}

/** The command-line arguments of `claude`. The prompt is not one of them: it goes in on standard input. */
export function claudeArgs(call: HarnessCall, resumeSession?: string): string[] {
  const { tools, allowed } = claudeTools(call);
  return [
    "-p",
    "--output-format",
    "json",
    "--model",
    call.harness.model,
    "--effort",
    call.harness.effort ?? "medium",
    ...(call.maxTurns ? ["--max-turns", String(call.maxTurns)] : []),
    "--tools",
    tools.join(","),
    "--allowedTools",
    allowed.join(","),
    // Nothing from the person's own setup: no tool servers, slash commands or user settings.
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--setting-sources",
    "project",
    ...(resumeSession ? ["--resume", resumeSession] : []),
  ];
}

interface ClaudeJson {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  result?: string;
  session_id?: string;
  num_turns?: number;
  total_cost_usd?: number;
  usage?: {
    input_tokens?: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
    output_tokens?: number;
  };
}

/** One `claude -p` call, read from its JSON. */
export interface ClaudeRun {
  message: string;
  usage: TokenUsage | null;
  sessionId?: string;
  turns: number;
  apiPriceUsd?: number;
  /** Set when Claude Code reported an error (including stopping at the turn limit). */
  error?: string;
}

/** Input tokens are everything sent to the model, cached tokens included (as in usage.ts). */
function tokensOf(json: ClaudeJson): TokenUsage | null {
  const usage = json.usage;
  if (!usage) return null;
  return {
    input:
      (usage.input_tokens ?? 0) +
      (usage.cache_creation_input_tokens ?? 0) +
      (usage.cache_read_input_tokens ?? 0),
    output: usage.output_tokens ?? 0,
  };
}

/** Reads what `claude -p --output-format json` printed. Throws when it is not the JSON result. */
export function parseClaudeJson(stdout: string, maxTurns?: number): ClaudeRun {
  let json: ClaudeJson;
  try {
    json = JSON.parse(stdout.trim()) as ClaudeJson;
  } catch {
    throw new Error(`Claude Code did not print JSON. Its output ended:\n${tailLines(stdout, 10)}`);
  }
  if (typeof json !== "object" || json === null || json.type !== "result") {
    throw new Error("Claude Code printed JSON, but not a result.");
  }
  const run: ClaudeRun = {
    message: typeof json.result === "string" ? json.result : "",
    usage: tokensOf(json),
    sessionId: json.session_id,
    turns: json.num_turns ?? 0,
    apiPriceUsd: json.total_cost_usd,
  };
  if (json.subtype === "error_max_turns") {
    run.error = `Claude Code stopped at the turn limit (${run.turns} turns${maxTurns ? `, limit ${maxTurns}` : ""}).`;
  } else if (json.is_error || (json.subtype && json.subtype !== "success")) {
    run.error = `Claude Code reported an error${json.subtype ? ` (${json.subtype})` : ""}: ${run.message || "no message"}`;
  }
  return run;
}

/** Starts `claude`, writes the prompt to its standard input and returns what it printed. */
function spawnClaude(
  args: string[],
  prompt: string,
  call: HarnessCall,
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn("claude", args, {
      cwd: call.cwd,
      env: claudeEnv(call.env),
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, call.timeoutMs);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new Error(`Could not start claude: ${error.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(
          new Error(`Claude Code timed out after ${Math.round(call.timeoutMs / 60_000)} minutes.`),
        );
      } else resolve({ stdout, stderr, code });
    });
    child.stdin.on("error", () => {}); // `claude` may exit before it reads everything
    child.stdin.end(prompt);
  });
}

/**
 * Runs one stage with Claude Code. When the stage's final check finds problems, the problems go back
 * into the same session (`--resume <session id>`), up to MAX_REPAIRS times, as the Ollama loop does.
 */
export async function runClaudeCode(call: HarnessCall): Promise<HarnessResult> {
  const log = (line: string) => call.logFile && appendAgentLog(call.logFile, line);
  log(`--- claude code call at ${new Date().toISOString()} ---`);
  const total = {
    usage: null as TokenUsage | null,
    turns: 0,
    apiPriceUsd: 0,
    sessionId: call.resumeSession as string | undefined,
  };
  const fail = (message: string, problems?: string) => {
    const error = new AgentError(message);
    if (total.usage) error.usage = total.usage;
    if (problems !== undefined) error.problems = problems;
    log(`agent failed: ${message}`);
    return error;
  };

  /** One call: the first with the stage prompt, later ones resume the session with a short message. */
  const once = async (prompt: string): Promise<string> => {
    const args = claudeArgs(call, total.sessionId);
    log(`$ claude ${args.join(" ")}`);
    let run: ClaudeRun;
    try {
      const out = await spawnClaude(args, prompt, call);
      try {
        run = parseClaudeJson(out.stdout, call.maxTurns);
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        throw new Error(
          `${why}\nExit code ${out.code}. Error output:\n${tailLines(out.stderr, 10)}`,
        );
      }
    } catch (error) {
      throw fail(error instanceof Error ? error.message : String(error));
    }
    if (run.usage) {
      total.usage = {
        input: (total.usage?.input ?? 0) + run.usage.input,
        output: (total.usage?.output ?? 0) + run.usage.output,
      };
    }
    total.turns += run.turns;
    // Claude Code's price is the running total of the whole session (a resumed call includes the
    // earlier ones), unlike its tokens and turns, which are per call. So keep the latest, not the sum.
    total.apiPriceUsd = run.apiPriceUsd ?? total.apiPriceUsd;
    total.sessionId = run.sessionId ?? total.sessionId;
    log(
      `claude: ${run.turns} turns, ${run.usage?.input ?? "unknown"} input and ${run.usage?.output ?? "unknown"} output tokens, API price $${(run.apiPriceUsd ?? 0).toFixed(4)} (not billed on a subscription)`,
    );
    log(run.message);
    if (run.error) throw fail(run.error);
    return run.message;
  };

  let message = await once(call.prompt);
  if (call.repair && !call.repair.accepts(message)) {
    log(`  answer not accepted; asking once more: ${call.repair.ask}`);
    message = await once(call.repair.ask);
  }
  for (let repairs = 0; ; repairs++) {
    const problems = await call.finalCheck?.();
    if (!problems) break;
    if (repairs >= MAX_REPAIRS) {
      throw fail(
        `The result still has problems after ${MAX_REPAIRS} repairs:\n${problems}`,
        problems,
      );
    }
    log(`  final check found problems (repair ${repairs + 1} of ${MAX_REPAIRS})`);
    message = await once(
      `Your changes still have these problems:\n${problems}\nFix them, then answer with one short sentence.`,
    );
  }
  return {
    message,
    usage: total.usage,
    sessionId: total.sessionId,
    turns: total.turns,
    apiPriceUsd: total.apiPriceUsd,
  };
}

/** Runs `claude` with a few arguments and returns what it printed; never throws. */
function runQuick(args: string[], env: NodeJS.ProcessEnv) {
  return new Promise<{ ok: boolean; output: string }>((resolve) => {
    const child = spawn("claude", args, { env: claudeEnv(env), stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    const timer = setTimeout(() => child.kill(), 30_000);
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolve({ ok: false, output: "" });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, output });
    });
  });
}

export const NOT_SIGNED_IN =
  "Claude Code is not installed / not signed in on this PC: run claude and sign in";

/** Throws one clear line when Claude Code is not installed or not signed in. Called before the first stage. */
export async function checkClaudeCode(env: NodeJS.ProcessEnv): Promise<void> {
  const status = await runQuick(["auth", "status"], env);
  let signedIn = false;
  try {
    signedIn = (JSON.parse(status.output) as { loggedIn?: boolean }).loggedIn === true;
  } catch {
    // Not JSON: not installed, or an older version.
  }
  if (!signedIn) throw new Error(NOT_SIGNED_IN);
}
