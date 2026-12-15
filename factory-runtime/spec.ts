/**
 * Reads a Factory tree written with the Open Factory Spec 0.2.0 and checks it.
 *
 * Two kinds of check, as the spec asks:
 * 1. Each file against the spec's own JSON Schema files (copied, unchanged, into spec-schemas/0.2.0/).
 * 2. The rules that span several files (SPEC.md section 5), which JSON Schema cannot express.
 *
 * It only reads the spec's own paths, so other files in the folder are ignored.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, normalize, relative, sep } from "node:path";
import { Ajv2020, type ErrorObject, type ValidateFunction } from "ajv/dist/2020.js";
import { parseDocument } from "yaml";

export const SPEC_VERSION = "0.2.0";
const SCHEMA_DIR = new URL(`./spec-schemas/${SPEC_VERSION}/`, import.meta.url);

export type Mapping = Record<string, unknown>;

/** A worker.md or automation.md: its frontmatter fields and its Markdown body (the prompt). */
export interface SpecDocument {
  file: string;
  fields: Mapping;
  body: string;
}

export interface FactoryTree {
  root: string;
  factory: Mapping;
  workers: Map<string, SpecDocument>;
  automations: Map<string, SpecDocument>;
  runners: Map<string, Mapping>;
}

export interface LoadResult {
  tree: FactoryTree;
  /** Every problem found, as "<file>: <what is wrong>". Empty means the tree is valid. */
  problems: string[];
}

function loadValidators(): Record<
  "factory" | "worker" | "automation" | "runner",
  ValidateFunction
> {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  const read = (name: string) =>
    JSON.parse(readFileSync(new URL(`${name}.schema.json`, SCHEMA_DIR), "utf8")) as Mapping;
  // The schemas point at each other by file name ("common.schema.json#/$defs/...").
  ajv.addSchema(read("common"), "common.schema.json");
  const compile = (name: string) => ajv.compile(read(name));
  return {
    factory: compile("factory"),
    worker: compile("worker"),
    automation: compile("automation"),
    runner: compile("runner"),
  };
}

let validators: ReturnType<typeof loadValidators> | undefined;

function describeErrors(file: string, errors: ErrorObject[] | null | undefined): string[] {
  // An "if" error only repeats that a "then"/"else" branch failed; that branch reports its own, clearer error.
  return (errors ?? [])
    .filter((error) => error.keyword !== "if")
    .map((error) => {
      const where = error.instancePath || "(top level)";
      const extra =
        error.keyword === "additionalProperties"
          ? ` ("${String(error.params.additionalProperty)}")`
          : error.keyword === "required"
            ? ` ("${String(error.params.missingProperty)}")`
            : "";
      return `${file}: ${where} ${error.message ?? "is invalid"}${extra}`;
    });
}

/** Parses YAML text into a mapping. Duplicate keys are an error (SPEC.md section 3). */
function parseMapping(file: string, text: string, problems: string[]): Mapping {
  const document = parseDocument(text, { uniqueKeys: true });
  for (const error of document.errors) problems.push(`${file}: ${error.message.split("\n")[0]}`);
  const value: unknown = document.errors.length > 0 ? {} : document.toJS();
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    if (document.errors.length === 0) problems.push(`${file}: must be a YAML mapping`);
    return {};
  }
  return value as Mapping;
}

/** Splits "---\n<yaml>\n---\n<body>" (SPEC.md section 3). Line endings are normalized first. */
function readSpecDocument(root: string, file: string, problems: string[]): SpecDocument {
  const text = readFileSync(join(root, file), "utf8").replace(/\r\n?/g, "\n");
  const match = /^---\n([\s\S]*?)\n?---(?:\n|$)([\s\S]*)$/.exec(text);
  if (!match) {
    problems.push(`${file}: must start with a "---" line and have a matching closing "---" line`);
    return { file, fields: {}, body: "" };
  }
  return { file, fields: parseMapping(file, match[1] ?? "", problems), body: match[2] ?? "" };
}

function listDirectories(path: string): string[] {
  if (!existsSync(path)) return [];
  return readdirSync(path, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/** A prompt file must exist inside the Factory root. */
function promptFileProblem(root: string, path: string): string | null {
  if (isAbsolute(path)) return `prompt file "${path}" must be a path inside the factory folder`;
  const inside = relative(root, normalize(join(root, path)));
  if (inside.startsWith("..") || inside.split(sep).includes("..")) {
    return `prompt file "${path}" must be a path inside the factory folder`;
  }
  const full = join(root, inside);
  if (!existsSync(full) || !statSync(full).isFile()) return `prompt file "${path}" does not exist`;
  return null;
}

function asMapping(value: unknown): Mapping {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Mapping)
    : {};
}

/** The stage names a list of edges, or a single edge, points to. */
function edgeTargets(edges: unknown): string[] {
  if (typeof edges === "string") return [edges];
  if (Array.isArray(edges)) return edges.map((edge) => String(asMapping(edge).stage));
  return [];
}

/** SPEC.md section 5.3, for one scope and (recursively) its nested scopes. */
function checkScope(
  scope: Mapping,
  scopeName: string,
  context: { root: string; workers: Set<string>; seen: Set<string>; problems: string[] },
): void {
  const at = (text: string) => context.problems.push(`factory.yaml: blueprint ${text}`);
  const stages = asMapping(scope.stages);
  const names = Object.keys(stages);

  for (const target of edgeTargets(asMapping(scope.start).to)) {
    if (!names.includes(target))
      at(`${scopeName} start goes to "${target}", which is not a stage in this scope`);
  }

  const graph = new Map<string, string[]>();
  for (const name of names) {
    if (context.seen.has(name)) at(`stage name "${name}" is used more than once`);
    context.seen.add(name);
    const stage = asMapping(stages[name]);
    if (typeof stage.worker === "string" && !context.workers.has(stage.worker)) {
      at(
        `stage "${name}" uses worker "${stage.worker}", but workers/${stage.worker}/worker.md does not exist`,
      );
    }
    const prompt = asMapping(stage.prompt);
    if (typeof prompt.file === "string") {
      const problem = promptFileProblem(context.root, prompt.file);
      if (problem) at(`stage "${name}": ${problem}`);
    }
    const targets = edgeTargets(stage.to);
    for (const target of targets) {
      if (target !== "end" && !names.includes(target)) {
        at(`stage "${name}" goes to "${target}", which is not "end" or a stage in the same scope`);
      }
    }
    graph.set(name, targets);
    if (stage.stages !== undefined) checkScope(stage, `stage "${name}"`, context);
  }

  // "end" must be reachable from "start" in every scope.
  const queue = edgeTargets(asMapping(scope.start).to).filter((target) => names.includes(target));
  const reached = new Set<string>(queue);
  let endReached = false;
  while (queue.length > 0) {
    for (const target of graph.get(queue.shift() as string) ?? []) {
      if (target === "end") endReached = true;
      else if (names.includes(target) && !reached.has(target)) {
        reached.add(target);
        queue.push(target);
      }
    }
  }
  if (!endReached) at(`${scopeName}: "end" cannot be reached from "start"`);
}

/** Reads the Factory tree in `root` and returns it together with every problem found. */
export function loadFactoryTree(root: string): LoadResult {
  validators ??= loadValidators();
  const problems: string[] = [];
  const tree: FactoryTree = {
    root,
    factory: {},
    workers: new Map(),
    automations: new Map(),
    runners: new Map(),
  };

  // factory.yaml
  if (!existsSync(join(root, "factory.yaml"))) {
    problems.push("factory.yaml: missing (every Factory needs exactly one)");
  } else {
    tree.factory = parseMapping(
      "factory.yaml",
      readFileSync(join(root, "factory.yaml"), "utf8"),
      problems,
    );
    if (!validators.factory(tree.factory))
      problems.push(...describeErrors("factory.yaml", validators.factory.errors));
  }

  // workers/<name>/worker.md
  for (const name of listDirectories(join(root, "workers"))) {
    const file = `workers/${name}/worker.md`;
    if (!existsSync(join(root, file))) {
      problems.push(`${file}: missing`);
      continue;
    }
    const doc = readSpecDocument(root, file, problems);
    if (!validators.worker(doc.fields))
      problems.push(...describeErrors(file, validators.worker.errors));
    tree.workers.set(name, doc);
  }

  // automations/<name>/automation.md
  for (const name of listDirectories(join(root, "automations"))) {
    const file = `automations/${name}/automation.md`;
    if (!existsSync(join(root, file))) {
      problems.push(`${file}: missing`);
      continue;
    }
    const doc = readSpecDocument(root, file, problems);
    if (!validators.automation(doc.fields))
      problems.push(...describeErrors(file, validators.automation.errors));
    tree.automations.set(name, doc);
  }

  // runners/<name>.yaml
  if (existsSync(join(root, "runners"))) {
    for (const entry of readdirSync(join(root, "runners")).sort()) {
      if (!entry.endsWith(".yaml")) continue;
      const file = `runners/${entry}`;
      const runner = parseMapping(file, readFileSync(join(root, file), "utf8"), problems);
      if (!validators.runner(runner))
        problems.push(...describeErrors(file, validators.runner.errors));
      tree.runners.set(entry.slice(0, -".yaml".length), runner);
    }
  }

  checkCrossFileRules(tree, problems);
  return { tree, problems };
}

/** SPEC.md section 5: rules that span several files. */
function checkCrossFileRules(tree: FactoryTree, problems: string[]): void {
  const workerNames = new Set(tree.workers.keys());
  const blueprint =
    tree.factory.blueprint === undefined ? undefined : asMapping(tree.factory.blueprint);

  // Workers (5.2)
  if (workerNames.size === 0) problems.push("workers/: at least one worker is required");
  const foremen = [...tree.workers].filter(([, doc]) => doc.fields.workerRole === "foreman");
  if (foremen.length !== 1) {
    problems.push(
      `workers/: exactly one worker must have "workerRole: foreman", found ${foremen.length}${
        foremen.length > 0 ? ` (${foremen.map(([name]) => name).join(", ")})` : ""
      }`,
    );
  }
  const runnerProblem = (file: string, runner: unknown) => {
    if (typeof runner === "string" && !tree.runners.has(runner)) {
      problems.push(`${file}: runner "${runner}" does not exist (expected runners/${runner}.yaml)`);
    }
  };
  runnerProblem("factory.yaml", asMapping(tree.factory.workerDefaults).runner);
  for (const doc of tree.workers.values()) {
    runnerProblem(doc.file, doc.fields.runner);
    if (blueprint && doc.fields.spawnableBy !== undefined) {
      problems.push(`${doc.file}: "spawnableBy" is not allowed when factory.yaml has a blueprint`);
    }
    for (const spawner of (doc.fields.spawnableBy as unknown[] | undefined) ?? []) {
      if (!workerNames.has(String(spawner))) {
        problems.push(`${doc.file}: spawnableBy names "${String(spawner)}", which is not a worker`);
      }
    }
  }

  // Blueprint (5.3)
  const stageNames = new Set<string>();
  if (blueprint) {
    const foreman = foremen[0]?.[0];
    if (foreman !== undefined && blueprint.worker !== foreman) {
      problems.push(`factory.yaml: blueprint worker must be the foreman ("${foreman}")`);
    }
    checkScope(blueprint, "root scope", {
      root: tree.root,
      workers: workerNames,
      seen: stageNames,
      problems,
    });
  }

  // Automations (5.4)
  const overrides = ["model", "harness", "runner", "secrets", "mcpServers", "requiredRepos"];
  for (const doc of tree.automations.values()) {
    const { worker, stage } = doc.fields;
    if (typeof worker === "string" && !workerNames.has(worker)) {
      problems.push(`${doc.file}: worker "${worker}" does not exist`);
    }
    if (typeof stage === "string") {
      if (!blueprint)
        problems.push(`${doc.file}: targets stage "${stage}", but factory.yaml has no blueprint`);
      else if (!stageNames.has(stage))
        problems.push(`${doc.file}: stage "${stage}" does not exist`);
      for (const key of overrides) {
        if (doc.fields[key] !== undefined)
          problems.push(`${doc.file}: "${key}" is not allowed with "stage"`);
      }
    }
    runnerProblem(doc.file, doc.fields.runner);
  }
}
