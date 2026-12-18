import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CHECK_NAMES } from "./checks.ts";
import { EFFORT_LEVELS } from "./claude-code-agent.ts";
import type { FactoryTree, Mapping } from "./spec.ts";

/**
 * Decision OF1: this runtime runs the Open Factory Spec files in `factory/`, and refuses by name,
 * before any work starts, the few spec features that would change what the factory does if they
 * were quietly ignored. Everything else the spec allows is simply not used. Fields that start with
 * `x-` are our own extensions (see `extensions/`); the ones this runtime knows are listed below.
 */

/** Spec fields refused where they appear, with the reason. */
const REFUSED_KEYS: Record<string, Record<string, string>> = {
  "factory.yaml": {
    hooks: "hooks would run code or block actions that this runtime never runs",
    mcpServers: "tool servers (MCP) are not offered to the agent",
    cloudProviders: "cloud access is not set up",
    integrations: "integrations are not connected",
    scorerDefaults: "scorers are not run",
  },
  "factory.yaml workerDefaults": {
    hooks: "hooks would run code or block actions that this runtime never runs",
    mcpServers: "tool servers (MCP) are not offered to the agent",
  },
  worker: {
    hooks: "hooks would run code or block actions that this runtime never runs",
    mcpServers: "tool servers (MCP) are not offered to the agent",
  },
  blueprint: {
    gates: "gates (human approval) are not supported; our blueprint has none",
    stages: "nested blueprints are not supported",
    start: "nested blueprints are not supported",
  },
};

/** Spec folders that would be ignored, so a non-empty one is refused. */
const REFUSED_FOLDERS: Record<string, string> = {
  skills: "skills are not supported",
  webhooks: "webhooks are not supported",
  scorers: "scorers are not run",
  benchmarks: "benchmarks are not run",
  automations: "automations are not run: GitHub starts the factory (.github/workflows/factory.yml)",
  runners: "runners are not used: the factory runs on the computer that starts it",
};

/** The `x-` fields a stage may carry; each one is described next to its code in `extensions/`. */
const STAGE_EXTENSIONS = [
  "x-checks",
  "x-max-turns",
  "x-token-budget",
  "x-timeout-minutes",
  "x-read-only",
  "x-code-facts",
  "x-claude-token-budget",
];

/**
 * The harness types this runtime starts: Ollama (a model running on this computer, driven by our
 * own loop) and claude-code (the spec's own value, run by claude-code-agent.ts). Which one a run
 * uses is picked by FACTORY_AGENT (extensions/factory-agent.ts).
 */
export const HARNESS_TYPES = ["ollama", "claude-code"] as const;

/** Model names are put into requests, so only plain characters are accepted. */
const SAFE_MODEL = /^[A-Za-z0-9._:/-]*$/;

function isMapping(value: unknown): value is Mapping {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function refuseKeys(where: string, value: unknown, group: string, out: string[]) {
  if (!isMapping(value)) return;
  for (const [key, reason] of Object.entries(REFUSED_KEYS[group] ?? {})) {
    if (value[key] !== undefined) out.push(`${where}: "${key}" is not supported (${reason})`);
  }
}

function checkModelName(where: string, model: unknown, out: string[]) {
  if (typeof model === "string" && !SAFE_MODEL.test(model)) {
    out.push(`${where}: model "${model}" has characters that are not allowed`);
  }
}

function checkHarness(where: string, harness: unknown, out: string[]) {
  if (!isMapping(harness)) return;
  const type = harness.type;
  if (typeof type === "string" && !(HARNESS_TYPES as readonly string[]).includes(type)) {
    out.push(
      `${where}: harness type "${type}" is not supported (supported: ${HARNESS_TYPES.join(", ")})`,
    );
  }
  checkModelName(`${where} harness`, harness.model, out);
}

function checkStages(stages: Mapping, out: string[]) {
  for (const [name, stage] of Object.entries(stages)) {
    if (!isMapping(stage)) continue;
    const where = `factory.yaml: blueprint stage "${name}"`;
    refuseKeys(where, stage, "blueprint", out);
    for (const key of Object.keys(stage)) {
      if (key.startsWith("x-") && !STAGE_EXTENSIONS.includes(key)) {
        out.push(`${where}: extension "${key}" is not known to this runtime`);
      }
    }
    const checks = stage["x-checks"];
    if (checks !== undefined) {
      if (!Array.isArray(checks) || checks.some((c) => typeof c !== "string")) {
        out.push(`${where}: "x-checks" must be a list of check names`);
      } else {
        for (const check of checks) {
          if (!(CHECK_NAMES as readonly string[]).includes(check)) {
            out.push(`${where}: unknown check "${check}" (known: ${CHECK_NAMES.join(", ")})`);
          }
        }
      }
    }
    for (const key of [
      "x-max-turns",
      "x-token-budget",
      "x-claude-token-budget",
      "x-timeout-minutes",
    ]) {
      const value = stage[key];
      if (
        value !== undefined &&
        !(typeof value === "number" && Number.isInteger(value) && value > 0)
      ) {
        out.push(`${where}: "${key}" must be a whole number above 0`);
      }
    }
    for (const key of ["x-token-budget", "x-claude-token-budget"]) {
      if (stage[key] !== undefined && !(Array.isArray(checks) && checks.includes("token-budget"))) {
        out.push(`${where}: "${key}" needs "token-budget" in "x-checks"`);
      }
    }
  }
}

/** Everything in a valid Factory tree that this runtime cannot honour. Empty means it can run. */
export function unsupportedFeatures(tree: FactoryTree): string[] {
  const out: string[] = [];
  const { factory } = tree;

  refuseKeys("factory.yaml", factory, "factory.yaml", out);
  const defaults = factory.workerDefaults;
  refuseKeys("factory.yaml workerDefaults", defaults, "factory.yaml workerDefaults", out);
  if (isMapping(defaults)) {
    checkHarness("factory.yaml workerDefaults", defaults.harness, out);
    checkModelName("factory.yaml workerDefaults", defaults.model, out);
    const claude = defaults["x-claude-code"];
    if (isMapping(claude)) {
      checkModelName("factory.yaml workerDefaults x-claude-code", claude.model, out);
      if (!(EFFORT_LEVELS as readonly string[]).includes(String(claude.effort ?? "medium"))) {
        out.push(
          `factory.yaml workerDefaults x-claude-code: "effort" must be ${EFFORT_LEVELS.slice(0, -1).join(", ")} or ${EFFORT_LEVELS.at(-1)}`,
        );
      }
    }
  }

  const blueprint = factory.blueprint;
  if (blueprint === undefined) {
    out.push("factory.yaml: this runtime needs a blueprint (runs without one are not supported)");
  } else if (isMapping(blueprint) && isMapping(blueprint.stages)) {
    checkStages(blueprint.stages, out);
  }

  for (const [name, worker] of tree.workers) {
    refuseKeys(`workers/${name}/worker.md`, worker.fields, "worker", out);
    checkHarness(`workers/${name}/worker.md`, worker.fields.harness, out);
    checkModelName(`workers/${name}/worker.md`, worker.fields.model, out);
  }

  for (const [folder, reason] of Object.entries(REFUSED_FOLDERS)) {
    const path = join(tree.root, folder);
    if (existsSync(path) && readdirSync(path).length > 0) out.push(`${folder}/: ${reason}`);
  }
  return out;
}
