import { z } from "zod";

export interface FactorySettings {
  modelUrl: string;
  model: string;
  /** Secret. Read from .env; never written to events, spans, prompts or the gates' environment. */
  apiKey: string;
  /** Rough budget for repository files shown to the model (1 token is about 4 characters). */
  contextTokens: number;
}

/** Gemini's OpenAI-compatible endpoint. The default model is a free-tier one: verify it at run time. */
export const DEFAULT_MODEL_URL = "https://generativelanguage.googleapis.com/v1beta/openai";
export const DEFAULT_MODEL = "gemini-3.5-flash-lite";

export function loadFactorySettings(env: NodeJS.ProcessEnv = process.env): FactorySettings {
  const apiKey = env.FACTORY_MODEL_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "FACTORY_MODEL_KEY is not set. Get a free key at https://aistudio.google.com/apikey and put it in your .env file (see .env.example).",
    );
  }
  return {
    modelUrl: (env.FACTORY_MODEL_URL || DEFAULT_MODEL_URL).replace(/\/+$/, ""),
    model: env.FACTORY_MODEL || DEFAULT_MODEL,
    apiKey,
    contextTokens: 24_000,
  };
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

const ChatResponse = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().nullable() }) })).min(1),
  usage: z
    .object({ prompt_tokens: z.number().optional(), completion_tokens: z.number().optional() })
    .optional(),
});

/** One call to an OpenAI-compatible chat endpoint. */
export async function chat(settings: FactorySettings, messages: ChatMessage[]): Promise<ChatReply> {
  let response: Response;
  try {
    response = await fetch(`${settings.modelUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${settings.apiKey}` },
      body: JSON.stringify({ model: settings.model, messages, temperature: 0.2 }),
      signal: AbortSignal.timeout(180_000),
    });
  } catch (error) {
    throw new Error(
      `Could not reach the model at ${settings.modelUrl}: ${error instanceof Error ? error.message : error}`,
    );
  }
  if (!response.ok) {
    const hint =
      response.status === 401 || response.status === 403
        ? " Check FACTORY_MODEL_KEY."
        : response.status === 429
          ? " Rate limit reached: wait a minute and try again."
          : response.status === 404
            ? ` Check FACTORY_MODEL (${settings.model}).`
            : "";
    throw new Error(`The model returned HTTP ${response.status}.${hint}`);
  }
  const parsed = ChatResponse.parse(await response.json());
  return {
    content: parsed.choices[0]?.message.content ?? "",
    promptTokens: parsed.usage?.prompt_tokens ?? 0,
    completionTokens: parsed.usage?.completion_tokens ?? 0,
  };
}
