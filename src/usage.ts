import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** One model call, as one line of `data/usage.jsonl`. Token counts are `null` when the provider gave none: never a guess. */
export interface UsageRecord {
  /** When the call finished, as an ISO 8601 time. */
  time: string;
  provider: string;
  model: string;
  kind: "embed" | "generate";
  inputTokens: number | null;
  outputTokens: number | null;
  /** Which command made the call: "server", "ask" or "ingest". */
  command: string;
}

let currentCommand = "other";

/** Usage lines older than this many days are dropped from the log. */
export const USAGE_KEEP_DAYS = 90;

/** Log files already trimmed by this process, so each is trimmed once, before its first append. */
const trimmed = new Set<string>();

/**
 * Drops lines older than `USAGE_KEEP_DAYS`. Unreadable lines are kept as they are (never lost by a trim).
 * Writes a temporary file and renames it over the log, so a crash never loses the whole log.
 */
export async function trimUsageLog(logPath: string, now: Date = new Date()): Promise<void> {
  let text: string;
  try {
    text = await readFile(logPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  const cutoff = now.getTime() - USAGE_KEEP_DAYS * 24 * 60 * 60 * 1000;
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const kept = lines.filter((line) => {
    const record = parseRecord(line);
    return !record || Date.parse(record.time) >= cutoff;
  });
  if (kept.length === lines.length) return;
  const temp = `${logPath}.tmp`;
  await writeFile(temp, kept.length > 0 ? `${kept.join("\n")}\n` : "");
  await rename(temp, logPath);
}

/** Each command (`ask`, `ingest`, `start`) says who it is once, so every logged call carries it. */
export function setUsageCommand(command: "server" | "ask" | "ingest"): void {
  currentCommand = command;
}

/** Appends one call to the usage log. Never throws: a log problem must not break an answer. */
export async function recordUsage(
  logPath: string,
  call: Omit<UsageRecord, "time" | "command">,
): Promise<void> {
  const record: UsageRecord = { time: new Date().toISOString(), ...call, command: currentCommand };
  try {
    await mkdir(dirname(logPath), { recursive: true });
    if (!trimmed.has(logPath)) {
      trimmed.add(logPath);
      await trimUsageLog(logPath);
    }
    await appendFile(logPath, `${JSON.stringify(record)}\n`);
  } catch (error) {
    console.warn(
      `Warning: could not write the usage log (${logPath}): ${error instanceof Error ? error.message : error}`,
    );
  }
}

/** Reads the usage log. A missing file is an empty log; lines that are not valid records are skipped and counted. */
export async function readUsage(
  logPath: string,
): Promise<{ records: UsageRecord[]; skipped: number }> {
  let text: string;
  try {
    text = await readFile(logPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { records: [], skipped: 0 };
    throw error;
  }
  const records: UsageRecord[] = [];
  let skipped = 0;
  for (const line of text.split(/\r?\n/).filter((l) => l.trim())) {
    const record = parseRecord(line);
    if (record) records.push(record);
    else skipped++;
  }
  return { records, skipped };
}

function parseRecord(line: string): UsageRecord | undefined {
  try {
    const r = JSON.parse(line) as Record<string, unknown>;
    const tokens = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
    if (
      typeof r.time !== "string" ||
      Number.isNaN(Date.parse(r.time)) ||
      typeof r.provider !== "string" ||
      typeof r.model !== "string" ||
      (r.kind !== "embed" && r.kind !== "generate")
    ) {
      return undefined;
    }
    return {
      time: r.time,
      provider: r.provider,
      model: r.model,
      kind: r.kind,
      inputTokens: tokens(r.inputTokens),
      outputTokens: tokens(r.outputTokens),
      command: typeof r.command === "string" ? r.command : "other",
    };
  } catch {
    return undefined;
  }
}

/** Google counts its free-tier day in Pacific Time (midnight there), so this report does too. */
const DAY_ZONE = "America/Los_Angeles";
const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: DAY_ZONE });

/** The calendar day (`YYYY-MM-DD`, Pacific Time) a moment falls on. */
export function dayOf(time: Date): string {
  return dayFormat.format(time);
}

export interface UsageRow {
  provider: string;
  model: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  /** Calls whose provider gave no token count (they add nothing to the sums). */
  unreported: number;
}

/** Sums calls per provider and model for the days from `firstDay` to `lastDay` (both `YYYY-MM-DD`, inclusive). */
export function summarize(records: UsageRecord[], firstDay: string, lastDay: string): UsageRow[] {
  const rows = new Map<string, UsageRow>();
  for (const r of records) {
    const day = dayOf(new Date(r.time));
    if (day < firstDay || day > lastDay) continue;
    const key = `${r.provider}\u0000${r.model}`;
    const row = rows.get(key) ?? {
      provider: r.provider,
      model: r.model,
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      unreported: 0,
    };
    row.calls++;
    row.inputTokens += r.inputTokens ?? 0;
    row.outputTokens += r.outputTokens ?? 0;
    if (r.inputTokens === null && r.outputTokens === null) row.unreported++;
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) =>
    `${a.provider} ${a.model}`.localeCompare(`${b.provider} ${b.model}`),
  );
}
