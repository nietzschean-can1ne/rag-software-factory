import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { assertNotDeprecatedModelProvider, HOST, loadSettings } from "./config.ts";
import { chooseModelOnFirstLaunch } from "./first-launch.ts";
import { ingest } from "./ingest.ts";
import { assertLlmReady } from "./llm.ts";
import { openBrowser } from "./open-browser.ts";
import { createAppServer, listen } from "./server.ts";
import { startTelemetry } from "./telemetry.ts";
import { setUsageCommand } from "./usage.ts";

async function main(): Promise<void> {
  assertNotDeprecatedModelProvider(process.env);
  // The same .env that `npm start` loads (the current folder).
  await chooseModelOnFirstLaunch(
    process.env,
    resolve(".env"),
    process.stdin,
    process.stdout,
    Boolean(process.stdin.isTTY),
  );
  const settings = loadSettings();
  await assertLlmReady(settings);
  const shutdownTelemetry = startTelemetry(settings);
  if (!existsSync(join(settings.dbPath, "embedder.json"))) {
    console.log(
      "No bakery database found yet; reading the documents first (this takes a moment)...",
    );
    setUsageCommand("ingest");
    const result = await ingest(settings);
    console.log(`Ingested ${result.files} files into ${result.chunks} chunks.`);
  }
  setUsageCommand("server");
  // Send any traces still waiting in Langfuse's batch before the process stops.
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      void shutdownTelemetry()
        .catch(() => {})
        .finally(() => process.exit(0));
    });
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
