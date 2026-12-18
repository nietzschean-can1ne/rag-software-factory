import type { Mapping } from "../spec.ts";

/**
 * Our extension (decision: docs/design/factory.md): FACTORY_AGENT picks what runs each stage.
 *
 *   claude   Claude Code (`claude -p`) signed in with your Claude subscription. The default.
 *   ollama   our own agent loop with a local Ollama model: free, offline.
 *   gemini, openai, grok   our own agent loop with that company's model (providers.ts).
 *
 * It is read from `.env` (the factory command loads it), and in GitHub Actions from the repository
 * variable FACTORY_AGENT (the workflow copies it into the environment).
 */
export const FACTORY_AGENTS = ["claude", "ollama", "gemini", "openai", "grok"] as const;
export type FactoryAgent = (typeof FACTORY_AGENTS)[number];

/** Used when FACTORY_AGENT is not set. */
export const DEFAULT_FACTORY_AGENT: FactoryAgent = "claude";

/** The agent to use: FACTORY_AGENT, or claude when it is unset or empty. Throws on any other value. */
export function factoryAgent(env: NodeJS.ProcessEnv): FactoryAgent {
  const value = env.FACTORY_AGENT?.trim().toLowerCase();
  if (!value) return DEFAULT_FACTORY_AGENT;
  if ((FACTORY_AGENTS as readonly string[]).includes(value)) return value as FactoryAgent;
  throw new Error(
    `FACTORY_AGENT="${env.FACTORY_AGENT}" is not one of: ${FACTORY_AGENTS.join(", ")}.`,
  );
}

/** The model and effort Claude Code uses, from `x-claude-code` in factory.yaml's workerDefaults. */
export function claudeCodeSettings(defaults: Mapping): { model: string; effort: string } {
  const settings = defaults["x-claude-code"] as Mapping | undefined;
  return {
    model: typeof settings?.model === "string" ? settings.model : "claude-opus-5-5",
    effort: typeof settings?.effort === "string" ? settings.effort : "medium",
  };
}
