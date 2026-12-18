import { loadSettings } from "./config.ts";
import { dayOf, readUsage, summarize, type UsageRow } from "./usage.ts";

const DEFAULT_DAYS = 28;
const LIMITS_URL = "https://aistudio.google.com/rate-limit";

function table(rows: UsageRow[]): string[] {
  if (rows.length === 0) return ["  (no calls)"];
  const n = (v: number) => v.toLocaleString("en-US");
  const model = Math.max(5, ...rows.map((r) => `${r.provider} ${r.model}`.length));
  const lines = [
    `  ${"model".padEnd(model)}  ${"calls".padStart(6)}  ${"input".padStart(10)}  ${"output".padStart(10)}`,
  ];
  for (const r of rows) {
    lines.push(
      `  ${`${r.provider} ${r.model}`.padEnd(model)}  ${n(r.calls).padStart(6)}  ${n(r.inputTokens).padStart(10)}  ${n(r.outputTokens).padStart(10)}`,
    );
  }
  const unreported = rows.reduce((sum, r) => sum + r.unreported, 0);
  if (unreported > 0)
    lines.push(`  (${unreported} calls reported no token counts; they add nothing to the sums)`);
  return lines;
}

/** Subtracts calendar days from a `YYYY-MM-DD` date in UTC (Coordinated Universal Time) so Daylight Saving Time (DST) transitions never shift the window. */
function subtractCalendarDays(ymd: string, deltaDays: number): string {
  const [year, month, day] = ymd.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day - deltaDays)).toISOString().slice(0, 10);
}

/** The text `npm run usage` prints. `now` is a parameter so tests can fix the date. */
export function formatUsageReport(
  records: Parameters<typeof summarize>[0],
  skipped: number,
  days: number,
  now: Date,
): string {
  const today = dayOf(now);
  const first = subtractCalendarDays(today, days - 1);
  const usesGemini = records.some((r) => r.provider === "gemini");
  const lines = [
    "Model usage counted by this app on this computer",
    "(tokens are the pieces of text a model reads and writes; days run midnight to midnight Pacific Time)",
    "",
    `Today (${today})`,
    ...table(summarize(records, today, today)),
    "",
    `Last ${days} days (${first} to ${today})`,
    ...table(summarize(records, first, today)),
    "",
    ...(usesGemini
      ? [
          "This counts only calls made by this app on this computer. Google AI Studio is the official total for your Google project, and it shows your limits:",
          LIMITS_URL,
        ]
      : [
          "This counts only calls made by this app on this computer. Check your provider's dashboard for official totals and limits.",
        ]),
  ];
  if (skipped > 0) lines.push("", `${skipped} unreadable lines in the usage log were skipped.`);
  return lines.join("\n");
}

async function main(): Promise<void> {
  const daysFlag = process.argv.indexOf("--days");
  const days = daysFlag === -1 ? DEFAULT_DAYS : Number(process.argv[daysFlag + 1]);
  if (!Number.isInteger(days) || days < 1) {
    console.error("Usage: npm run usage [-- --days N]   (N is a whole number, 1 or more)");
    process.exitCode = 1;
    return;
  }
  const { records, skipped } = await readUsage(loadSettings().usageLogPath);
  console.log(formatUsageReport(records, skipped, days, new Date()));
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
