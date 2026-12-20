import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_PORT, loadSettings } from "../src/config.ts";

describe("loadSettings blank environment values and endpoint validation", () => {
  it("falls back to defaults for blank strings from .env", () => {
    const settings = loadSettings({
      LLM_PROVIDER: "",
      EMBED_PROVIDER: "",
      PORT: "",
      DB_PATH: "",
      DOCS_DIR: "",
      OTEL_TRACES_EXPORTER: "",
      OTEL_SERVICE_NAME: "",
      GEMINI_BASE_URL: "",
      OPENAI_BASE_URL: "",
      ANTHROPIC_BASE_URL: "",
      XAI_BASE_URL: "",
      OLLAMA_HOST: "",
      NO_OPEN: "",
      CI: "",
    });
    expect(settings.provider).toBe("gemini");
    expect(settings.embedProvider).toBe("gemini");
    expect(settings.port).toBe(DEFAULT_PORT);
    expect(settings.dbPath).toBe(resolve("data/lancedb"));
    expect(settings.docsDir).toBe(resolve("bakery-docs"));
    expect(settings.traceExporter).toBe("none");
    expect(settings.serviceName).toBe("moonbeam-bakery-assistant");
    expect(settings.geminiBaseUrl).toBe("https://generativelanguage.googleapis.com/v1beta");
    expect(settings.openaiBaseUrl).toBe("https://api.openai.com/v1");
    expect(settings.anthropicBaseUrl).toBe("https://api.anthropic.com/v1");
    expect(settings.xaiBaseUrl).toBe("https://api.x.ai/v1");
    expect(settings.ollamaHost).toBe("http://localhost:11434");
    expect(settings.openBrowser).toBe(true);
  });

  it("validates LANGFUSE_BASE_URL and OTEL_EXPORTER_OTLP_ENDPOINT strictly", () => {
    const base = { LLM_PROVIDER: "ollama" };
    expect(() => loadSettings({ ...base, LANGFUSE_BASE_URL: "not a url" })).toThrow(
      /LANGFUSE_BASE_URL must be a full URL/,
    );
    expect(() =>
      loadSettings({ ...base, LANGFUSE_BASE_URL: "http://us.cloud.langfuse.com" }),
    ).toThrow(/LANGFUSE_BASE_URL must start with https/);
    expect(() => loadSettings({ ...base, LANGFUSE_BASE_URL: "ftp://localhost:3000" })).toThrow(
      /LANGFUSE_BASE_URL must start with https/,
    );
    expect(() =>
      loadSettings({ ...base, OTEL_EXPORTER_OTLP_ENDPOINT: "ftp://localhost:4318" }),
    ).toThrow(/OTEL_EXPORTER_OTLP_ENDPOINT must start with https/);

    const ok = loadSettings({
      ...base,
      LANGFUSE_PUBLIC_KEY: "pk",
      LANGFUSE_SECRET_KEY: "sk",
      LANGFUSE_BASE_URL: "http://127.0.0.1:3000/",
    });
    expect(ok.langfuse?.baseUrl).toBe("http://127.0.0.1:3000");
  });

  it("still rejects deprecated MODEL_PROVIDER when LLM_PROVIDER is blank", () => {
    expect(() => loadSettings({ MODEL_PROVIDER: "ollama", LLM_PROVIDER: "" })).toThrow(
      /MODEL_PROVIDER was renamed to LLM_PROVIDER/,
    );
  });
});
