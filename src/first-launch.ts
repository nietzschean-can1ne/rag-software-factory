import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { DEFAULT_PROVIDER } from "./config.ts";

/** The choices, in the order they are shown. The first is the default. */
const CHOICES = [
  { name: "claude", label: "Claude" },
  { name: "ollama", label: "Ollama" },
  { name: "gemini", label: "Gemini" },
  { name: "openai", label: "OpenAI" },
  { name: "grok", label: "Grok" },
] as const;

export const QUESTION = `Which model should answer questions? ${CHOICES.map(
  (choice, index) => `${index + 1}) ${choice.label}${index === 0 ? " (default)" : ""}`,
).join(" ")}\n> `;

/** Turns what was typed into a provider name: Enter is Claude, a number or a name picks one, anything else is undefined. */
export function parseChoice(typed: string): string | undefined {
  const text = typed.trim().toLowerCase();
  if (!text) return DEFAULT_PROVIDER;
  return CHOICES.find((choice, index) => text === String(index + 1) || text === choice.name)?.name;
}

/** Puts `LLM_PROVIDER=<name>` in the .env file: replaces an empty `LLM_PROVIDER=` line, or adds one. Nothing else changes. */
export function saveChoice(envFile: string, name: string): void {
  const text = existsSync(envFile) ? readFileSync(envFile, "utf8") : "";
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const line = /^LLM_PROVIDER=[^\r\n]*/m;
  const next = line.test(text)
    ? text.replace(line, `LLM_PROVIDER=${name}`)
    : `${text}${text && !text.endsWith("\n") ? eol : ""}LLM_PROVIDER=${name}${eol}`;
  writeFileSync(envFile, next);
}

/**
 * The first time the server starts (`LLM_PROVIDER` empty) and a person is at the terminal, asks which model
 * answers questions, saves the choice in `.env` so it is never asked again, and applies it to this run.
 * When nobody can answer (tests, CI (continuous integration)) it asks nothing: the default (Claude) is used.
 */
export async function chooseModelOnFirstLaunch(
  env: NodeJS.ProcessEnv,
  envFile: string,
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
  inputIsTerminal: boolean,
): Promise<void> {
  if (env.LLM_PROVIDER?.trim() || !inputIsTerminal) return;
  const readline = createInterface({ input, output });
  const abort = new AbortController();
  let cancelled = false;
  readline.once("SIGINT", () => {
    cancelled = true;
    abort.abort();
  });
  readline.once("close", () => abort.abort());
  try {
    let choice: string | undefined;
    while (!choice) {
      let answer: string;
      try {
        answer = await readline.question(QUESTION, { signal: abort.signal });
      } catch (error) {
        if (cancelled) throw new Error("Setup cancelled.");
        const code = (error as { code?: string } | null)?.code;
        if (code === "ABORT_ERR" || code === "ERR_USE_AFTER_CLOSE") return;
        throw error;
      }
      choice = parseChoice(answer);
      if (!choice) output.write("Please type 1, 2, 3, 4 or 5 (or press Enter for Claude).\n");
    }
    saveChoice(envFile, choice);
    env.LLM_PROVIDER = choice;
    output.write(`Saved LLM_PROVIDER=${choice} in .env. Change it there any time.\n`);
  } finally {
    readline.close();
  }
}
