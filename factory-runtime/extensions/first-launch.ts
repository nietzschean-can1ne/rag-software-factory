import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import {
  DEFAULT_FACTORY_AGENT,
  FACTORY_AGENTS,
  type FactoryAgent,
  factoryAgent,
} from "./factory-agent.ts";

/**
 * Our extension: the one question the factory ever asks. On the first launch (FACTORY_AGENT is
 * not set) at a terminal, it asks which model to use and saves the answer to `.env`, so it is never
 * asked again. Without a terminal (the GitHub runner, tests) it never asks and uses claude.
 */
export const QUESTION =
  "Which model should the factory use? 1) Claude (default) 2) Ollama 3) Gemini 4) OpenAI 5) Grok";

/** "" or "1" to "5" or a name, to an agent; undefined when it is none of those. */
export function parseChoice(answer: string): FactoryAgent | undefined {
  const text = answer.trim().toLowerCase();
  if (text === "") return DEFAULT_FACTORY_AGENT;
  const byNumber = FACTORY_AGENTS[Number(text) - 1];
  if (/^[1-5]$/.test(text) && byNumber) return byNumber;
  return (FACTORY_AGENTS as readonly string[]).includes(text) ? (text as FactoryAgent) : undefined;
}

/** Adds FACTORY_AGENT=<agent> to the file (or fills an existing blank assignment) unless a value is set already. Creates the file when missing. */
export function saveAgent(envFile: string, agent: FactoryAgent): void {
  const text = existsSync(envFile) ? readFileSync(envFile, "utf8") : "";
  if (/^[ \t]*FACTORY_AGENT[ \t]*=[ \t]*\S/m.test(text)) return;
  if (/^[ \t]*FACTORY_AGENT[ \t]*=[ \t]*\r?$/m.test(text)) {
    writeFileSync(
      envFile,
      text.replace(/^([ \t]*)FACTORY_AGENT[ \t]*=[ \t]*(\r?)$/m, `$1FACTORY_AGENT=${agent}$2`),
    );
    return;
  }
  const lead = text === "" || text.endsWith("\n") ? "" : "\n";
  appendFileSync(envFile, `${lead}FACTORY_AGENT=${agent}\n`);
}

/**
 * The agent for this run. Asks (once, at a terminal) only when FACTORY_AGENT is not set; the answer
 * is saved to `envFile`. `ask` is the terminal question, replaced in tests.
 */
export async function chooseFactoryAgent(
  env: NodeJS.ProcessEnv,
  options: {
    envFile: string;
    isTerminal: boolean;
    ask?: (question: string) => Promise<string>;
  },
): Promise<FactoryAgent> {
  if (env.FACTORY_AGENT?.trim() || !options.isTerminal) return factoryAgent(env);
  const ask =
    options.ask ??
    (async (question: string) => {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        return await rl.question(question);
      } finally {
        rl.close();
      }
    });
  let agent: FactoryAgent | undefined;
  while (!agent) agent = parseChoice(await ask(`${QUESTION}\n> `));
  saveAgent(options.envFile, agent);
  env.FACTORY_AGENT = agent;
  console.log(`Saved FACTORY_AGENT=${agent} to ${options.envFile}. Change it there any time.`);
  return agent;
}
