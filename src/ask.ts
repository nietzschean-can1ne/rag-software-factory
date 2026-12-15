import { answerQuestion } from "./answer.ts";
import { loadSettings } from "./config.ts";
import { AppError } from "./errors.ts";
import { formatSources } from "./prompt.ts";
import { initTelemetry, withSpan } from "./telemetry.ts";

async function main(): Promise<void> {
  const question = process.argv.slice(2).join(" ").trim();
  if (!question) {
    console.error('Usage: npm run ask "your question"');
    process.exitCode = 1;
    return;
  }
  const settings = loadSettings();
  const shutdown = initTelemetry({
    serviceName: settings.serviceName,
    exporter: settings.traceExporter,
    traceContent: settings.traceContent,
  });
  try {
    const result = await withSpan("ask", {}, () => answerQuestion(settings, question));
    console.log(result.answer);
    if (result.sources.length > 0) console.log(`\nSources:\n${formatSources(result.sources)}`);
  } catch (error) {
    console.error(error instanceof AppError ? error.message : error);
    process.exitCode = 1;
  } finally {
    await shutdown();
  }
}

await main();
