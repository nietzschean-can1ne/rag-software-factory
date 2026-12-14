import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { HOST, loadSettings } from "./config.ts";
import { ingest } from "./ingest.ts";
import { assertModelReady } from "./llm.ts";
import { createAppServer, listen } from "./server.ts";
import { initTelemetry } from "./telemetry.ts";

function openBrowser(url: string): void {
  const [command, args]: [string, string[]] =
    process.platform === "win32"
      ? ["cmd", ["/c", "start", "", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  const child = spawn(command, args, { stdio: "ignore", detached: true });
  child.on("error", () =>
    console.log(`(Could not open a browser automatically. Open ${url} yourself.)`),
  );
  child.unref();
}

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
