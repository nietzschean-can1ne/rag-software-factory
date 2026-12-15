import { loadSettings, type Settings } from "../src/config.ts";
import { PROVIDERS } from "../src/providers/index.ts";

export interface FactorySettings {
  /** The shared app settings: `LLM_PROVIDER`, `LLM_MODEL` and the provider's standard key. Secrets stay inside. */
  app: Settings;
  /** The model name the factory asks (`LLM_MODEL`, or the provider's default). */
  model: string;
  /** Rough budget for repository files shown to the model (1 token is about 4 characters). */
  contextTokens: number;
}

/** Reads the same settings as the app. Stops with the provider's own advice when its key is missing. */
export function loadFactorySettings(env: NodeJS.ProcessEnv = process.env): FactorySettings {
  const app = loadSettings(env);
  const provider = PROVIDERS[app.provider](app);
  provider.assertReady(); // a missing key stops the run before anything is created
  return { app, model: provider.chatModel, contextTokens: 24_000 };
}

export interface ChatMessage {
  role: "system" | "user";
  content: string;
}

export interface ChatReply {
  content: string;
  promptTokens: number;
  completionTokens: number;
}

/**
 * One call to the chosen provider (`src/providers/`). The providers take one prompt, so the system
 * and user messages are joined into it, in order, separated by a blank line.
 */
export async function chat(settings: FactorySettings, messages: ChatMessage[]): Promise<ChatReply> {
  const provider = PROVIDERS[settings.app.provider](settings.app);
  const { text, attributes } = await provider.generate(
    messages.map((message) => message.content).join("\n\n"),
  );
  return {
    content: text,
    promptTokens: Number(attributes["gen_ai.usage.input_tokens"] ?? 0),
    completionTokens: Number(attributes["gen_ai.usage.output_tokens"] ?? 0),
  };
}
