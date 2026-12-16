import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CHECK_NAMES } from "./checks.ts";
import type { FactoryTree, Mapping } from "./spec.ts";

/**
 * Decision OF1: our runtime supports a subset of the Open Factory Spec, and refuses everything else
 * by name before any work starts. A field that is read and quietly ignored would make the files
 * look portable when they are not. Each list below is what this runtime supports; anything else
 * (except `x-` extension fields) is refused.
 */
const SUPPORTED = {
  factory: [
    "schemaVersion",
    "name",
    "description",
    "codeForges",
    "repositories",
    "secrets",
    "networkPolicy",
    "workerDefaults",
    "blueprint",
  ],
  workerDefaults: ["model", "harness", "runner", "secrets"],
  worker: ["description", "workerRole", "model", "harness", "runner", "secrets", "networkPolicy"],
  harness: ["type", "model", "auth"],
  blueprint: ["worker", "start", "stages"],
  stage: ["displayName", "description", "worker", "inputs", "outputs", "prompt", "to"],
  stageExtensions: [
    "x-checks",
    "x-on-check-failure",
    "x-max-turns",
    "x-token-budget",
    "x-timeout-minutes",
    "x-fallback-model",
    "x-read-only",
  ],
  runner: ["description", "platform", "setupCommands"],
  automation: ["displayName", "enabled", "triggers"],
} as const;

/** Harness types this runtime can start (decision OF5). */
export const HARNESS_TYPES = ["claude-code", "codex", "gemini", "ollama"] as const;

/** Model names go on a command line, so only plain characters are accepted. */
const SAFE_MODEL = /^[A-Za-z0-9._:/-]*$/;

/** Folders of the spec this runtime does not run yet (design section 5). */
const UNSUPPORTED_FOLDERS: Record<string, string> = {
  skills: "skills are not supported yet",
  webhooks: "webhooks are not supported",
  scorers: "scorers arrive in phase 5",
  benchmarks: "benchmarks arrive in phase 5",
};

function isMapping(value: unknown): value is Mapping {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extraKeys(value: unknown, allowed: readonly string[]): string[] {
  if (!isMapping(value)) return [];
  return Object.keys(value).filter((key) => !key.startsWith("x-") && !allowed.includes(key));
}

function refuseKeys(where: string, value: unknown, allowed: readonly string[], out: string[]) {
  for (const key of extraKeys(value, allowed)) {
    out.push(`${where}: "${key}" is not supported by this runtime`);
  }
}

function checkModelName(where: string, model: unknown, out: string[]) {
  if (typeof model === "string" && !SAFE_MODEL.test(model)) {
    out.push(`${where}: model "${model}" has characters that are not allowed`);
  }
}

function checkHarness(where: string, harness: unknown, out: string[]) {
  if (!isMapping(harness)) return;
  refuseKeys(`${where} harness`, harness, SUPPORTED.harness, out);
  const type = harness.type;
  if (typeof type === "string" && !(HARNESS_TYPES as readonly string[]).includes(type)) {
    out.push(
      `${where}: harness type "${type}" is not supported (supported: ${HARNESS_TYPES.join(", ")})`,
    );
  }
  checkModelName(`${where} harness`, harness.model, out);
}

function checkStages(stages: Mapping, siblings: Set<string>, out: string[]) {
  for (const [name, stage] of Object.entries(stages)) {
    if (!isMapping(stage)) continue;
    const where = `factory.yaml: blueprint stage "${name}"`;
    if (stage.gates !== undefined) {
      out.push(`${where}: "gates" (human approval) are not supported yet; our blueprint has none`);
    }
    if (stage.stages !== undefined || stage.start !== undefined) {
      out.push(`${where}: nested stages are not supported yet`);
    }
    refuseKeys(where, stage, [...SUPPORTED.stage, "gates", "stages", "start"], out);
    for (const key of Object.keys(stage)) {
      if (key.startsWith("x-") && !(SUPPORTED.stageExtensions as readonly string[]).includes(key)) {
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
    for (const key of ["x-max-turns", "x-token-budget", "x-timeout-minutes"]) {
      const value = stage[key];
      if (
        value !== undefined &&
        !(typeof value === "number" && Number.isInteger(value) && value > 0)
      ) {
        out.push(`${where}: "${key}" must be a whole number above 0`);
      }
    }
    checkModelName(`${where} x-fallback-model`, stage["x-fallback-model"], out);
    if (
      stage["x-token-budget"] !== undefined &&
      !(Array.isArray(checks) && checks.includes("token-budget"))
    ) {
      out.push(`${where}: "x-token-budget" needs "token-budget" in "x-checks"`);
    }
    const onFailure = stage["x-on-check-failure"];
    if (onFailure !== undefined) {
      if (checks === undefined) out.push(`${where}: "x-on-check-failure" needs "x-checks"`);
      if (typeof onFailure !== "string" || (onFailure !== "end" && !siblings.has(onFailure))) {
        out.push(`${where}: "x-on-check-failure" must name a stage or "end"`);
      }
    }
  }
}

/** Everything in a valid Factory tree that this runtime cannot honour. Empty means it can run. */
/** The GitHub events .github/workflows/factory.yml (and factory-retry.yml) start the factory for. */
const GITHUB_EVENTS = [
  "issue_labeled",
  "issue_edited",
  "issue_comment_created",
  "workflow_dispatch",
  "push",
];

export function unsupportedFeatures(tree: FactoryTree): string[] {
  const out: string[] = [];
  const { factory } = tree;

  refuseKeys("factory.yaml", factory, SUPPORTED.factory, out);
  const defaults = factory.workerDefaults;
  refuseKeys("factory.yaml workerDefaults", defaults, SUPPORTED.workerDefaults, out);
  if (isMapping(defaults)) {
    checkHarness("factory.yaml workerDefaults", defaults.harness, out);
    checkModelName("factory.yaml workerDefaults", defaults.model, out);
  }

  const blueprint = factory.blueprint;
  if (blueprint === undefined) {
    out.push("factory.yaml: this runtime needs a blueprint (runs without one are not supported)");
  } else if (isMapping(blueprint)) {
    refuseKeys("factory.yaml blueprint", blueprint, SUPPORTED.blueprint, out);
    if (isMapping(blueprint.stages)) {
      checkStages(blueprint.stages, new Set(Object.keys(blueprint.stages)), out);
    }
  }

  for (const [name, worker] of tree.workers) {
    refuseKeys(`workers/${name}/worker.md`, worker.fields, SUPPORTED.worker, out);
    checkHarness(`workers/${name}/worker.md`, worker.fields.harness, out);
    checkModelName(`workers/${name}/worker.md`, worker.fields.model, out);
  }

  for (const [name, runner] of tree.runners) {
    const where = `runners/${name}.yaml`;
    refuseKeys(where, runner, SUPPORTED.runner, out);
    const platform = runner.platform;
    if (isMapping(platform) && platform.os !== undefined && platform.os !== "linux") {
      out.push(`${where}: only Linux runners are supported`);
    }
    if (isMapping(platform)) refuseKeys(`${where} platform`, platform, ["os", "linux"], out);
  }

  for (const [name, automation] of tree.automations) {
    const where = `automations/${name}/automation.md`;
    refuseKeys(where, automation.fields, SUPPORTED.automation, out);
    const triggers = automation.fields.triggers;
    for (const trigger of Array.isArray(triggers) ? triggers : []) {
      if (!isMapping(trigger)) continue;
      if (trigger.provider !== "github" || !GITHUB_EVENTS.includes(String(trigger.event))) {
        out.push(`${where}: only these GitHub triggers are supported: ${GITHUB_EVENTS.join(", ")}`);
      }
    }
  }

  for (const [folder, reason] of Object.entries(UNSUPPORTED_FOLDERS)) {
    const path = join(tree.root, folder);
    if (existsSync(path) && readdirSync(path).length > 0) out.push(`${folder}/: ${reason}`);
  }
  return out;
}
