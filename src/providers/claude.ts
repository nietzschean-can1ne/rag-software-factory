import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import type { Settings } from "../config.ts";
import { AppError } from "../errors.ts";
import { definedAttributes, type LlmProvider, num, REQUEST_TIMEOUT_MS } from "./types.ts";

// Claude Code's headless mode: https://code.claude.com/docs/en/headless (`-p`, `--output-format json`,
// `--tools ""` for no tools). The model id is from https://platform.claude.com/docs/en/about-claude/models.
const CHAT_MODEL = "claude-opus-5-5";
const COMMAND = "claude";

/** Both would make Claude Code bill per token on an API (application programming interface) account instead of using the subscription. */
const BILLING_VARIABLES = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"];

/** One plain line for every way `claude` can be unusable. Names the other choices. */
const UNAVAILABLE =
  "Claude is not available: install Claude Code and sign in with `claude` (it uses your Claude subscription), " +
  "or set LLM_PROVIDER to ollama, gemini, openai or grok in .env.";

/** The environment the `claude` child process gets: the parent's, without the two variables that switch it to per-token billing. */
export function claudeEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const copy = { ...env };
  for (const name of BILLING_VARIABLES) delete copy[name];
  return copy;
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
export function createClaude(settings: Settings): LlmProvider {
  const chatModel = settings.model ?? CHAT_MODEL;
  // No tools, no saved session, no skills, no settings files: the answer must come only from the prompt.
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
  // A neutral folder so a CLAUDE.md in the project is not read as an instruction.
  const options = () => ({ cwd: tmpdir(), env: claudeEnv(process.env) });

  return {
    name: "claude",
    chatModel,

    assertReady() {
      const probe = spawnSync(COMMAND, ["--version"], { ...options(), timeout: 30_000 });
      if (probe.error || probe.status !== 0) throw new AppError(UNAVAILABLE, 503);
    },

    async generate(prompt) {
      const stdout = await new Promise<string>((resolve, reject) => {
        const child = spawn(COMMAND, args, {
          ...options(),
          stdio: ["pipe", "pipe", "pipe"],
          timeout: REQUEST_TIMEOUT_MS,
        });
        let out = "";
        child.stdout.on("data", (chunk) => {
          out += chunk;
        });
        child.on("error", () => reject(new AppError(UNAVAILABLE, 503)));
        child.on("close", () => resolve(out));
        child.stdin.on("error", () => {});
        child.stdin.end(prompt);
      });
      let payload: ClaudeResult;
      try {
        payload = JSON.parse(stdout) as ClaudeResult;
      } catch {
        throw new AppError(UNAVAILABLE, 503);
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
