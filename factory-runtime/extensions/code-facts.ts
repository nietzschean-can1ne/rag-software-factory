import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, relative } from "node:path";

/**
 * Our own addition to the Open Factory Spec, not part of it: the facts the factory finds in the code
 * itself, before the spec stage (the first stage, "triage") writes the plain spec. The 14B model
 * writes correct code when it is told where to change it, but it cannot explore a project, so this
 * file (code, not the model) gathers three things:
 *   1. every source file with its exported functions and their signatures;
 *   2. the full content of the files the ticket most likely touches (what fits the window; the rest
 *      are shown as signatures only);
 *   3. for each exported function, the tests in test/ that check its exact output (toEqual and the
 *      like), so the spec can warn "do not change X: test Y checks its exact output".
 *
 * The model's window is 16,384 tokens, about 4 characters each, and the ticket, the prompts and the
 * agent's tool calls share it, so the facts are capped by FACTS_CHAR_BUDGET.
 */

/** About 6,000 tokens: the signatures, the pinned list and the full files together. */
export const FACTS_CHAR_BUDGET = 24_000;
/** The signatures of every file always go in; they are the cheap map of the project. */
const SIGNATURES_CHAR_BUDGET = 6_000;

export interface FunctionFact {
  name: string;
  /** The declaration line(s), without the body, for example `export function chunkText(text: string): string[]`. */
  signature: string;
}

export interface PinnedFact {
  /** The exported function whose exact output a test checks. */
  functionName: string;
  /** The file that exports it. */
  file: string;
  testFile: string;
  testName: string;
}

export interface CodeFacts {
  files: { path: string; functions: FunctionFact[] }[];
  /** Files whose full content is in the prompt, most relevant first. */
  fullFiles: { path: string; content: string }[];
  /** Every test outside test/acceptance/ that pins an exported function's exact output. */
  pinned: PinnedFact[];
  /** The files the ticket's words point at; only their functions and warnings are listed in full. */
  relevant: string[];
}

/** How many files the ticket may point at; the rest are listed by path only. */
const MAX_RELEVANT_FILES = 6;

const SOURCE_DIRS = ["src", "public"];
const SKIPPED = new Set(["node_modules", ".git", "dist"]);

function listFiles(root: string, dir: string): string[] {
  const start = join(root, dir);
  if (!existsSync(start)) return [];
  const found: string[] = [];
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (SKIPPED.has(entry.name)) continue;
      const full = join(folder, entry.name);
      if (entry.isDirectory()) walk(full);
      else found.push(relative(root, full).replaceAll("\\", "/"));
    }
  };
  walk(start);
  return found.sort();
}

/** The declaration of every `export function`, `export const x = (...) =>` and `export class` in a file. */
export function exportedFunctions(code: string): FunctionFact[] {
  const lines = code.split(/\r?\n/);
  const found: FunctionFact[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    const named =
      /^export\s+(?:default\s+)?(?:async\s+)?function\s*\*?\s*(\w+)/.exec(line) ??
      /^export\s+(?:const|let)\s+(\w+)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\(|\w+\s*=>|function)/.exec(
        line,
      ) ??
      /^export\s+(?:abstract\s+)?class\s+(\w+)/.exec(line);
    if (!named) continue;
    // A signature may run over several lines: read until the line that opens the body.
    let signature = line.trim();
    for (let j = i + 1; j < lines.length && j < i + 12 && !/(\{|=>|;)\s*$/.test(signature); j++) {
      signature += ` ${(lines[j] as string).trim()}`;
    }
    signature = signature
      .replace(/(\)(?:\s*:\s*[^={]+?)?)\s*=>.*$/, "$1")
      .replace(/\s*\{\s*$/, "")
      .replace(/\(\s+/g, "(")
      .replace(/,?\s+\)/g, ")");
    found.push({ name: named[1] as string, signature });
  }
  return found;
}

/** The words of a text that can point at code: names and route paths, lower case, a trailing "s" cut. */
function wordsOf(text: string): Set<string> {
  const words = new Set<string>();
  for (const word of text.toLowerCase().match(/[a-z][a-z0-9_]{3,}|\/[a-z0-9/_-]+/g) ?? []) {
    words.add(word.replace(/s$/, ""));
  }
  return words;
}

/**
 * Which files the ticket probably touches: a word shared with a file counts more the fewer files
 * contain it, so "sources" (everywhere) counts little and "/api/ask" (one file) counts a lot.
 */
export function rankFiles(files: Map<string, string>, ticket: string): string[] {
  const wanted = wordsOf(ticket);
  const inFile = new Map<string, Set<string>>();
  const containing = new Map<string, number>();
  for (const [path, code] of files) {
    const shared = new Set([...wordsOf(code)].filter((word) => wanted.has(word)));
    inFile.set(path, shared);
    for (const word of shared) containing.set(word, (containing.get(word) ?? 0) + 1);
  }
  const score = (path: string): number =>
    [...(inFile.get(path) as Set<string>)].reduce(
      (total, word) => total + 1 / (containing.get(word) as number),
      0,
    );
  return [...files.keys()]
    .map((path) => ({ path, score: score(path) }))
    .filter((entry) => entry.score > 0)
    .sort((x, y) => y.score - x.score || x.path.localeCompare(y.path))
    .map((entry) => entry.path);
}

const EXACT_CHECK =
  /\.\s*(?:toEqual|toStrictEqual|toBe|toMatchInlineSnapshot|toMatchSnapshot)\s*\(/;

/** The it(...) / test(...) blocks of a test file: its title and its text up to the next block. */
function testBlocks(code: string): { name: string; body: string }[] {
  const starts = [...code.matchAll(/\b(?:it|test)\s*\(\s*(["'`])(.+?)\1/g)];
  return starts.map((match, index) => ({
    name: match[2] as string,
    body: code.slice(match.index, starts[index + 1]?.index ?? code.length),
  }));
}

/** End index of one statement starting at `start`, ignoring semicolons inside strings and keeping chained lines. */
function statementEnd(body: string, start: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = start; i < body.length; i++) {
    const ch = body[i] as string;
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
    } else if (ch === "(" || ch === "[" || ch === "{") {
      depth++;
    } else if (ch === ")" || ch === "]" || ch === "}") {
      if (depth === 0) return i;
      depth--;
    } else if (depth === 0 && ch === ";") {
      return i + 1;
    } else if (depth === 0 && ch === "\n") {
      const rest = body.slice(i + 1).trimStart();
      if (!rest.startsWith(".")) return i;
    }
  }
  return body.length;
}

/**
 * True when a test body has `expect(fn(...)...).toEqual(...)` (or another exact check) in one
 * statement. A function that is merely called in a test that also checks something else is not pinned.
 */
function checksExactOutputOf(name: string, body: string): boolean {
  const start = new RegExp(`expect\\(\\s*(?:await\\s+)?${name}\\s*\\(`, "g");
  for (const match of body.matchAll(start)) {
    const statement = body.slice(match.index, statementEnd(body, match.index));
    if (EXACT_CHECK.test(statement)) return true;
  }
  return false;
}

/** True when a test file references the source file's module basename (for example in an import). */
function referencesModule(code: string, sourcePath: string): boolean {
  const file = basename(sourcePath);
  if (code.includes(file)) return true;
  const stem = basename(sourcePath, ".ts").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`["'][^"'\\n]*(?:^|[/\\\\])${stem}(?:\\.ts)?["']`).test(code);
}

/** Tests (outside test/acceptance/) that call an exported function and check its output exactly. */
export function pinnedTests(
  root: string,
  files: { path: string; functions: FunctionFact[] }[],
): PinnedFact[] {
  const testFiles = listFiles(root, "test").filter(
    (path) =>
      path.endsWith(".test.ts") && !path.startsWith("test/acceptance/") && !FACTORY_TEST.test(path),
  );
  const pinned: PinnedFact[] = [];
  for (const testFile of testFiles) {
    const code = readFileSync(join(root, testFile), "utf8");
    const blocks = testBlocks(code);
    for (const file of files) {
      if (file.functions.length === 0 || !referencesModule(code, file.path)) continue;
      for (const fn of file.functions) {
        const block = blocks.find((b) => checksExactOutputOf(fn.name, b.body));
        if (block) {
          pinned.push({ functionName: fn.name, file: file.path, testFile, testName: block.name });
        }
      }
    }
  }
  return pinned;
}

/** Reads the project at `root` and gathers the facts for one ticket's text. */
export function gatherCodeFacts(root: string, ticket: string): CodeFacts {
  const contents = new Map<string, string>();
  for (const dir of SOURCE_DIRS) {
    for (const path of listFiles(root, dir))
      contents.set(path, readFileSync(join(root, path), "utf8"));
  }
  const files = [...contents.entries()].map(([path, code]) => ({
    path,
    functions: path.endsWith(".ts") ? exportedFunctions(code) : [],
  }));

  const ranked = rankFiles(contents, ticket);
  const relevant = ranked.slice(0, MAX_RELEVANT_FILES);

  // Full files, most relevant first, while they fit after the signatures.
  const fullFiles: CodeFacts["fullFiles"] = [];
  let room =
    FACTS_CHAR_BUDGET - Math.min(signatureText(files, relevant).length, SIGNATURES_CHAR_BUDGET);
  for (const path of ranked) {
    const content = contents.get(path) as string;
    if (content.length > room) continue;
    fullFiles.push({ path, content });
    room -= content.length;
  }
  return { files, fullFiles, pinned: pinnedTests(root, files), relevant };
}

function signatureText(files: CodeFacts["files"], relevant: string[]): string {
  return files
    .map((file) => {
      if (!relevant.includes(file.path)) return `- ${file.path}`;
      return file.functions.length > 0
        ? `- ${file.path}\n${file.functions.map((fn) => `    ${fn.signature}`).join("\n")}`
        : `- ${file.path} (no exported functions)`;
    })
    .join("\n");
}

/** The signatures, cut to their budget (a project with very many functions is cut, not overflowed). */
function boundedSignatures(facts: Pick<CodeFacts, "files" | "relevant">): string {
  const text = signatureText(facts.files, facts.relevant);
  return text.length <= SIGNATURES_CHAR_BUDGET
    ? text
    : `${text.slice(0, SIGNATURES_CHAR_BUDGET)}\n    ... (cut: the list is too long)`;
}

/** The warnings for the files the ticket points at, one line per function. */
function pinnedText(facts: CodeFacts): string {
  return pinnedReportText(facts.pinned.filter((p) => facts.relevant.includes(p.file)));
}

/** The facts as the spec stage's prompt shows them: the map, the warnings and the files themselves. */
export function factsForPrompt(facts: CodeFacts): string {
  const full = facts.fullFiles
    .map((file) => `#### ${file.path}\n\`\`\`\n${file.content.trimEnd()}\n\`\`\``)
    .join("\n\n");
  return [
    "## Facts the factory found in the code (built by code, not by a model: they are correct)",
    `### Source files and their exported functions\n${boundedSignatures(facts)}`,
    `### Existing tests that check exact output\n${pinnedText(facts)}`,
    full ? `### Full content of the files this ticket most likely changes\n${full}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** What the issue comment keeps of the facts: no file contents (they are in the repository). */
export interface ReportFacts {
  files: CodeFacts["files"];
  /** The files given to the spec stage in full. */
  givenFiles: string[];
  pinned: PinnedFact[];
}

export function reportFactsOf(facts: CodeFacts): ReportFacts {
  return {
    files: facts.files,
    givenFiles: facts.fullFiles.map((file) => file.path),
    pinned: facts.pinned,
  };
}

/** Tests of the factory itself test the factory, not the app, so the facts leave them out. */
const FACTORY_TEST = /^test\/(?:factory-|ollama-agent\.test\.ts$)/;

/** One line per function, listing every test that pins it. */
function pinnedReportText(pinned: PinnedFact[]): string {
  const byFunction = new Map<string, PinnedFact[]>();
  for (const p of pinned) {
    if (FACTORY_TEST.test(p.testFile)) continue;
    const key = `${p.file}\0${p.functionName}`;
    byFunction.set(key, [...(byFunction.get(key) ?? []), p]);
  }
  if (byFunction.size === 0) return "- None found.";
  return [...byFunction.values()]
    .map((tests) => {
      const [first] = tests as [PinnedFact, ...PinnedFact[]];
      const list = tests.map((t) => `${t.testFile} "${t.testName}"`).join("; ");
      return `- Do not change the output of \`${first.functionName}\` (${first.file}): ${tests.length === 1 ? `test ${list} checks` : `tests ${list} check`} its exact output.`;
    })
    .join("\n");
}

/**
 * The facts as the issue comment shows them: only the files the issue is about, meaning the files
 * given to the spec stage and the files the stages changed (known only at the end of the run).
 */
export function factsForReport(facts: ReportFacts, changedFiles: readonly string[]): string {
  const about = new Set([...facts.givenFiles, ...changedFiles]);
  const files = facts.files.filter((file) => about.has(file.path));
  const pinned = facts.pinned.filter((p) => about.has(p.file));
  const listed = facts.givenFiles.map((path) => `\`${path}\``).join(", ");
  const signatures = boundedSignatures({ files, relevant: files.map((file) => file.path) });
  const body = [signatures, pinnedReportText(pinned)].filter(Boolean).join("\n\n");
  return [
    "**Facts the factory found in the code** (built by the factory, not by the model)",
    `<details>\n<summary>Source files, exported functions and tests that pin exact output</summary>\n\n${body}\n\n</details>`,
    listed ? `Files given to the spec stage in full: ${listed}.` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}
