import { existsSync } from "node:fs";
import { HOST, loadSettings } from "./config.ts";
import { ingest } from "./ingest.ts";
import { assertModelReady } from "./llm.ts";
import { openBrowser } from "./open-browser.ts";
import { createAppServer, listen } from "./server.ts";
import { initTelemetry } from "./telemetry.ts";

async function main(): Promise<void> {
  const settings = loadSettings();
  assertModelReady(settings);
  initTelemetry({
    serviceName: settings.serviceName,
    exporter: settings.traceExporter,
    traceContent: settings.traceContent,
  });
  if (!existsSync(settings.dbPath)) {
    console.log(
      "No bakery database found yet; reading the documents first (this takes a moment)...",
    );
    const result = await ingest(settings);
    console.log(`Ingested ${result.files} files into ${result.chunks} chunks.`);
  }
  const port = await listen(createAppServer(settings), settings.port);
  const url = `http://${HOST}:${port}`;
  console.log(`Moonbeam Bakery Assistant is running at ${url}  (press Ctrl+C to stop)`);
  if (settings.openBrowser) openBrowser(url);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
