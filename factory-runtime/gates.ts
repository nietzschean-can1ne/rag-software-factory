import { spawn } from "node:child_process";
import { withSpan } from "../src/telemetry.ts";
import type { EventLog } from "./events.ts";

export interface GateResult {
  name: string;
  ok: boolean;
  exitCode: number;
  durationMs: number;
  /** Last lines of the output (kept short so it can be shown and recorded). */
  output: string;
}

export interface Gate {
  name: string;
  run: () => Promise<{ ok: boolean; exitCode: number; output: string }>;
}

const TAIL_LINES = 30;
const TAIL_CHARS = 3000;

export function trimOutput(text: string): string {
  const tail = text.trim().split("\n").slice(-TAIL_LINES).join("\n");
  return tail.length > TAIL_CHARS ? `...${tail.slice(-TAIL_CHARS)}` : tail;
}

/** Variables a gate may see. Every key (GEMINI_API_KEY, OPENAI_API_KEY, XAI_API_KEY, ANTHROPIC_API_KEY) is deliberately not on this list. */
const ALLOWED_ENV = [
  "PATH",
  "Path",
  "PATHEXT",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "SystemRoot",
  "SYSTEMROOT",
  "ComSpec",
  "TEMP",
  "TMP",
  "TMPDIR",
  "LANG",
  "OLLAMA_HOST", // where the local model runs; not a secret
];

export function scrubbedEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = { CI: "true" };
  for (const name of ALLOWED_ENV) if (env[name] !== undefined) clean[name] = env[name];
  return clean;
}

/** A gate that runs a fixed command line (never text from an issue or from the model). */
export function commandGate(
  name: string,
  command: string,
  options: { cwd: string; env: NodeJS.ProcessEnv; inherit?: boolean },
): Gate {
  return {
    name,
    run: () =>
      new Promise((resolve) => {
        const child = spawn(command, {
          cwd: options.cwd,
          env: options.env,
          shell: true,
          stdio: options.inherit ? "inherit" : ["ignore", "pipe", "pipe"],
          timeout: 10 * 60_000,
        });
        let output = "";
        child.stdout?.on("data", (part) => {
          output += part;
        });
        child.stderr?.on("data", (part) => {
          output += part;
        });
        child.on("error", (error) => resolve({ ok: false, exitCode: -1, output: error.message }));
        child.on("close", (code) =>
          resolve({ ok: code === 0, exitCode: code ?? -1, output: trimOutput(output) }),
        );
      }),
  };
}

/** The repository's own checks, cheapest first. `npm run verify` is exactly this list. */
export function repoGates(options: {
  cwd: string;
  env: NodeJS.ProcessEnv;
  inherit?: boolean;
}): Gate[] {
  return [
    commandGate("typecheck", "npm run typecheck", options),
    commandGate("lint", "npm run lint", options),
    commandGate("test", "npm run test:unit", options),
    commandGate("build", "npm run build", options),
  ];
}

/** Runs gates in order and stops at the first failure. Each gate is one span and one event. */
export async function runGates(gates: Gate[], log?: EventLog): Promise<GateResult[]> {
  const results: GateResult[] = [];
  for (const gate of gates) {
    const started = Date.now();
    const result = await withSpan("factory.gate", { "gate.name": gate.name }, async (span) => {
      const outcome = await gate.run();
      span.setAttribute("gate.exit_code", outcome.exitCode);
      if (!outcome.ok) span.setAttribute("gate.first_error", outcome.output.split("\n")[0] ?? "");
      return outcome;
    });
    const entry = { name: gate.name, ...result, durationMs: Date.now() - started };
    results.push(entry);
    log?.emit(entry.ok ? "gate.passed" : "gate.failed", {
      gate: entry.name,
      exitCode: entry.exitCode,
      durationMs: entry.durationMs,
      ...(entry.ok ? {} : { error: entry.output }),
    });
    if (!entry.ok) break;
  }
  return results;
}

if (import.meta.main) {
  const results = await runGates(
    repoGates({ cwd: process.cwd(), env: process.env, inherit: true }),
  );
  const failed = results.find((result) => !result.ok);
  if (failed) {
    console.error(`\nverify failed at: ${failed.name}`);
    process.exit(1);
  }
}
