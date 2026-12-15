import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { loadSettings } from "../src/config.ts";
import { startTelemetry, withSpan } from "../src/telemetry.ts";

const base = { LLM_PROVIDER: "ollama" };

describe("OTLP settings", () => {
  it("is off when unset or blank", () => {
    expect(loadSettings({ ...base }).otlp).toBeUndefined();
    expect(loadSettings({ ...base, OTEL_EXPORTER_OTLP_ENDPOINT: "  " }).otlp).toBeUndefined();
  });

  it("trims the endpoint and parses the headers", () => {
    const { otlp } = loadSettings({
      ...base,
      OTEL_EXPORTER_OTLP_ENDPOINT: " https://otlp.example.net/otlp/ ",
      OTEL_EXPORTER_OTLP_HEADERS: "Authorization=Basic abc=, x-other = 1 ,",
    });
    expect(otlp).toEqual({
      endpoint: "https://otlp.example.net/otlp",
      headers: { Authorization: "Basic abc=", "x-other": "1" },
    });
  });

  it("rejects a bad URL and a malformed header without echoing its value", () => {
    expect(() => loadSettings({ ...base, OTEL_EXPORTER_OTLP_ENDPOINT: "not a url" })).toThrow(
      /OTEL_EXPORTER_OTLP_ENDPOINT must be a full URL/,
    );
    expect(() =>
      loadSettings({ ...base, OTEL_EXPORTER_OTLP_ENDPOINT: "http://example.net" }),
    ).toThrow(/must start with https/);
    const env = {
      ...base,
      OTEL_EXPORTER_OTLP_ENDPOINT: "https://otlp.example.net",
      OTEL_EXPORTER_OTLP_HEADERS: "Basic-secret-value",
    };
    expect(() => loadSettings(env)).toThrow(/OTEL_EXPORTER_OTLP_HEADERS must look like/);
    expect(() => loadSettings(env)).not.toThrow(/secret-value/);
  });
});

describe("OTLP export", () => {
  it("sends spans to endpoint/v1/traces with the headers, and logs only the host", async () => {
    const received: { url: string; auth: string | undefined }[] = [];
    const server = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        received.push({ url: req.url ?? "", auth: req.headers.authorization });
        res.setHeader("content-type", "application/json").end("{}");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const settings = loadSettings({
      ...base,
      OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}/otlp`,
      OTEL_EXPORTER_OTLP_HEADERS: "Authorization=Basic hush",
    });
    const shutdown = startTelemetry(settings);
    await withSpan("ask", {}, async () => {});
    expect(received).toHaveLength(0); // batched until shutdown
    await shutdown();
    await new Promise((resolve) => server.close(resolve));

    expect(received).toEqual([{ url: "/otlp/v1/traces", auth: "Basic hush" }]);
    expect(log.mock.calls.flat().join("\n")).toContain(`127.0.0.1:${port}`);
    expect(log.mock.calls.flat().join("\n")).not.toContain("hush");
    log.mockRestore();
  });
});
