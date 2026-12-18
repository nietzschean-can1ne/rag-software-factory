import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { commandRunner } from "./checks.ts";
import { formatWorktree } from "./extensions/auto-format.ts";
import { compileRepairMessage, MAX_REPAIRS } from "./extensions/compile-gate.ts";
import { editCycleGuard, editCycleMessage } from "./extensions/edit-cycle-guard.ts";
import { saveRepairMessage } from "./extensions/files-changed.ts";
import { readBeforeEditGuard, readFirstMessage } from "./extensions/read-before-edit.ts";
import {
  failedAgain,
  REPEAT_NUDGE,
  repeatedCallGuard,
  reportsFailure,
} from "./extensions/repeated-call-nudge.ts";
import {
  restatedBlockEnds,
  restatedMessage,
  syntaxMessage,
  syntaxProblem,
} from "./extensions/syntax-gate.ts";
import { apiKeyFor, PROVIDERS, type ProviderName } from "./providers.ts";
import type { HarnessResult, TokenUsage } from "./usage.ts";

/**
 * The factory's own small agent loop, for a local model served by Ollama (https://ollama.com).
 *
 *   stage prompt -> Ollama -> tool call -> result -> Ollama -> ... -> final answer
 *
 * No agent program (Gemini CLI, Claude Code, Codex) is started. This file sends the conversation to
 * Ollama's chat endpoint with plain `fetch`, runs the tools the model asks for inside the repository
 * folder, appends the results and asks again, until the model answers without a tool call or the
 * turn limit is reached.
 */

export const DEFAULT_OLLAMA_HOST = "http://localhost:11434";

/**
 * Context window in tokens, sent as `options.num_ctx`. Ollama's own default is only 2048 to 4096
 * and silently cuts the start of the conversation, which here is the instructions. qwen2.5-coder:14b
 * supports 32768. 16384 holds the prompt plus a few files and uses about 1 GB of extra memory for
 * the key/value cache on top of the model's ~9 GB; 32768 would double that cache for a stage that
 * reads only a few small files.
 */
export const NUM_CTX = 16384;

/** A tool result longer than this is cut, so one big file cannot fill the context window. */
const MAX_RESULT_CHARS = 6000;
/** Used when the stage sets no `x-max-turns`. */
const DEFAULT_MAX_TURNS = 20;
const LIST_LIMIT = 200;

const SYSTEM_PROMPT =
  "You are a coding agent working in one repository. Use the tools to read and change files. " +
  "Call one tool at a time. Never read the same file twice: you already have its content. " +
  "To change a file that exists, read it once, then call edit_file with the exact lines from read_file in old_text and the replacement in new_text (never rewrite the whole file). " +
  'Example: {"name": "edit_file", "arguments": {"path": "src/a.ts", "old_text": "const x = 1;", "new_text": "const x = 2;"}}. ' +
  "Use write_file only for a new file, and run_tests to run the stage's test command. " +
  "When the work is done, answer with a short summary and no tool call.";

/** Short descriptions on purpose: a small model follows short prompts best. */
const TOOLS = [
  {
    name: "list_files",
    description: "List the files and folders in a folder.",
    properties: { dir: { type: "string", description: "Folder, e.g. src or ." } },
    required: ["dir"],
  },
  {
    name: "read_file",
    description: "Read a file.",
    properties: { path: { type: "string", description: "File path, e.g. src/server.ts" } },
    required: ["path"],
  },
  {
    name: "write_file",
    description:
      "Write a whole file. Only for a NEW file; to change an existing file use edit_file.",
    properties: {
      path: { type: "string", description: "File path" },
      content: { type: "string", description: "The full new content" },
    },
    required: ["path", "content"],
  },
  {
    name: "edit_file",
    description:
      "Change part of an existing file: replaces old_text (exactly one place in the file) with new_text.",
    properties: {
      path: { type: "string", description: "File path" },
      old_text: {
        type: "string",
        description:
          "Lines to replace, copied exactly from read_file, with enough context to be unique. Empty: add new_text at the end of the file",
      },
      new_text: { type: "string", description: "What to put there instead" },
    },
    required: ["path", "old_text", "new_text"],
  },
  {
    name: "run_tests",
    description: "Run the project's tests. Returns the end of the output.",
    properties: {},
    required: [],
  },
] as const;

const TOOL_NAMES: string[] = TOOLS.map((tool) => tool.name);

/** The tools that only look. A stage that must not change anything (triage, handoff) gets only these. */
const READ_ONLY_TOOLS = ["list_files", "read_file"];

/** The tools offered to the model, in Ollama's format. */
function ollamaTools(readOnly: boolean | undefined) {
  return TOOLS.filter((tool) => !readOnly || READ_ONLY_TOOLS.includes(tool.name)).map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: { type: "object", properties: tool.properties, required: tool.required },
    },
  }));
}

export interface ToolCall {
  name: string;
  args: Record<string, unknown>;
}

interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_calls?: unknown[];
  tool_name?: string;
}

/** "localhost:11434" or "http://host:11434/" (how people write OLLAMA_HOST) as a base URL. */
export function ollamaUrl(host: string | undefined): string {
  const value = (host ?? "").trim();
  if (!value) return DEFAULT_OLLAMA_HOST;
  return (/^https?:\/\//i.test(value) ? value : `http://${value}`).replace(/\/+$/, "");
}

/**
 * Stops the run early, with a message a student can act on, when Ollama is not running or the
 * model is not pulled (downloaded). Called once, before the first stage.
 */
export async function checkOllama(host: string, model: string): Promise<void> {
  let tags: { models?: { name?: string }[] };
  try {
    const response = await fetch(`${host}/api/tags`, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    tags = (await response.json()) as typeof tags;
  } catch {
    throw new Error(
      `Ollama is not reachable at ${host}. Start Ollama (open the Ollama app, or run: ollama serve) and try again.`,
    );
  }
  const wanted = model.includes(":") ? model : `${model}:latest`;
  if (!(tags.models ?? []).some((m) => m.name === wanted)) {
    throw new Error(`The model ${model} is not pulled yet. Run: ollama pull ${model}`);
  }
}

/** Resolves `path` inside `root`. Throws for anything outside it (.. or an absolute path elsewhere). */
export function insideRoot(root: string, path: string): string {
  const full = resolve(root, path);
  const rel = relative(root, full);
  if (
    rel === ".." ||
    (rel.startsWith("..") && (rel[2] === "/" || rel[2] === "\\")) ||
    isAbsolute(rel)
  ) {
    throw new Error(`Path "${path}" is outside the repository folder.`);
  }
  if (rel.split(/[\\/]/)[0]?.toLowerCase() === ".git") {
    throw new Error("The .git folder is off limits.");
  }
  return full;
}

function cut(text: string, max = MAX_RESULT_CHARS): string {
  return text.length <= max
    ? text
    : `${text.slice(0, max)}\n[cut: ${text.length - max} more characters]`;
}

function stringArg(args: Record<string, unknown>, name: string): string {
  const value = args[name];
  if (typeof value !== "string") throw new Error(`Missing argument "${name}" (a string).`);
  return value;
}

/**
 * Some models (qwen2.5-coder is one) write the tool call as JSON in the message text instead of
 * `tool_calls`, sometimes inside a code fence or <tool_call> tags, sometimes after a sentence that
 * says what they are about to do. Returns the first valid call to one of our tools, else an empty
 * list (the text is then the final answer).
 */
export function parseTextToolCalls(text: string): ToolCall[] {
  const plain = text.replace(/<\/?tool_call>/gi, "");
  const calls = callsIn(plain.replace(/^\s*```(?:json)?\s*|\s*```\s*$/gi, "").trim());
  if (calls.length > 0) return calls;
  // Prose first ("First, let's fix the import. ```json {"name": ...} ```"): a call later in the text,
  // fenced or not, counts too. Only a valid call to one of our tools is taken, so an answer that
  // merely shows some JSON is still the final answer.
  for (const match of plain.matchAll(/\{\s*"name"\s*:/g)) {
    const later = callsIn(plain.slice(match.index));
    if (later.length > 0) return later;
  }
  return [];
}

/** The calls in a text that starts with the JSON (an object or a list), or an empty list. */
function callsIn(body: string): ToolCall[] {
  if (!body.startsWith("{") && !body.startsWith("[")) return [];
  // The model often writes one call, then more calls or comments after it, as it plans several
  // steps at once. Run only the first: its result may change what the model does next.
  const json = parseJson(body) ?? leadingObject(body);
  if (json === undefined) return [];
  const calls: ToolCall[] = [];
  for (const item of Array.isArray(json) ? json : [json]) {
    const call = item as { name?: unknown; arguments?: unknown; parameters?: unknown };
    if (typeof call?.name !== "string" || !TOOL_NAMES.includes(call.name)) return [];
    const args = readArgs(call.arguments ?? call.parameters);
    calls.push({ name: call.name, args });
  }
  return calls;
}

/** The JSON object the text starts with (braces counted, strings respected), or undefined. */
function leadingObject(text: string): unknown {
  if (!text.startsWith("{")) return undefined;
  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inString) {
      if (char === "\\") i++;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === "{") depth++;
    else if (char === "}" && --depth === 0) return parseJson(text.slice(0, i + 1));
  }
  return undefined;
}

/** JSON.parse, or undefined when the text is not JSON. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // A model that writes code into JSON may escape a character JSON does not know, such as \` in a
    // template string. Keep that backslash as plain text and try once more.
    try {
      return JSON.parse(text.replace(/\\["\\/bfnrtu]|\\/g, (m) => (m.length > 1 ? m : "\\\\")));
    } catch {
      return undefined;
    }
  }
}

/** Arguments arrive as an object, or as a JSON string from some models. */
function readArgs(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      return readArgs(JSON.parse(value));
    } catch {
      return {};
    }
  }
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

export interface AgentOptions {
  /** Base URL of Ollama, from ollamaUrl(). */
  host: string;
  /** Who answers: Ollama (default) or a hosted provider's OpenAI-compatible endpoint (providers.ts). */
  provider?: ProviderName;
  /** Replaces a hosted provider's base address (tests point it at a pretend server). Ollama uses `host`. */
  baseUrl?: string;
  /** Wait before a retry after HTTP 429 or 503, in milliseconds (a Retry-After header wins, up to 10 s). */
  retryWaitMs?: number;
  model: string;
  prompt: string;
  /** The repository folder; every tool is limited to it. */
  cwd: string;
  /** The environment `run_tests` sees (scrubbed: no secrets). */
  env: NodeJS.ProcessEnv;
  maxTurns?: number;
  timeoutMs: number;
  /** One line per event: each turn, tool call and result size. Written to the stage's agent log. */
  log: (line: string) => void;
  /** Hosted providers only: resolves the API (application programming interface) key without exposing secrets in `env`. */
  resolveApiKey?: (provider: ProviderName) => string;
  /**
   * Looked at when the model gives its final answer: returns the problems to fix (the model gets
   * them and may repair, `MAX_REPAIRS` times at most), or null when all is well. After the last
   * repair the problems end the run with an error that lists them.
   */
  finalCheck?: () => Promise<string | null>;
  /** The command `run_tests` runs. */
  testCommand?: string;
  /** Run before `testCommand`, so the tests do not fail on layout (extensions/auto-format.ts). */
  formatCommand?: string;
  /** Only list_files and read_file work: the stage may not write files or run the tests. */
  readOnly?: boolean;
  /** The stage must save at least one file: a final answer with no write_file or edit_file call gets one repair turn. */
  mustWriteFile?: boolean;
}

/**
 * Runs a tool; for write_file and edit_file, takes the change back (and throws) when it would bring
 * the file back to a content it had earlier in this stage (extensions/edit-cycle-guard.ts) or leaves a
 * .ts file that does not parse (extensions/syntax-gate.ts). An edit_file on a file the model has not
 * read in this stage is refused and answered with the file's content (extensions/read-before-edit.ts).
 */
async function runWithGuards(
  call: ToolCall,
  options: AgentOptions,
  cycles: ReturnType<typeof editCycleGuard>,
  reads: ReturnType<typeof readBeforeEditGuard>,
): Promise<string> {
  if (call.name === "read_file") {
    const content = await runTool(call, options);
    reads.markRead(insideRoot(options.cwd, stringArg(call.args, "path")));
    return content;
  }
  if (call.name !== "write_file" && call.name !== "edit_file") return runTool(call, options);
  const path = stringArg(call.args, "path");
  const file = insideRoot(options.cwd, path);
  if (call.name === "edit_file" && !reads.hasRead(file) && existsSync(file)) {
    reads.markRead(file);
    throw new Error(
      readFirstMessage(path, await runTool({ name: "read_file", args: { path } }, options)),
    );
  }
  const before = existsSync(file) ? readFileSync(file, "utf8") : undefined;
  if (before !== undefined) cycles.remember(path, before);
  let result = await runTool(call, options);
  let after = readFileSync(file, "utf8");
  // A .ts file that parsed before must still parse (see extensions/syntax-gate.ts).
  const broken = path.endsWith(".ts") ? syntaxProblem(after) : undefined;
  if (broken !== undefined && (before === undefined || syntaxProblem(before) === undefined)) {
    const restated =
      call.name === "edit_file" && before !== undefined
        ? restatedBlockEdit(before, call.args)
        : undefined;
    if (restated === undefined) {
      if (before === undefined) unlinkSync(file);
      else writeFileSync(file, before);
      throw new Error(syntaxMessage(path, broken));
    }
    writeFileSync(file, restated);
    after = restated;
    result = restatedMessage(path);
  }
  if (before !== undefined && after !== before && cycles.isBack(path, after)) {
    writeFileSync(file, before);
    throw new Error(editCycleMessage(path));
  }
  cycles.remember(path, after);
  if (call.name === "write_file") reads.markRead(file);
  return result;
}

function runTool(call: ToolCall, options: AgentOptions): Promise<string> | string {
  if (options.readOnly && !READ_ONLY_TOOLS.includes(call.name)) {
    throw new Error(
      `Tool "${call.name}" is not available in this stage. Tools: ${READ_ONLY_TOOLS.join(", ")}.`,
    );
  }
  switch (call.name) {
    case "list_files": {
      const dir = insideRoot(options.cwd, typeof call.args.dir === "string" ? call.args.dir : ".");
      const names = readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.name !== "node_modules" && entry.name !== ".git")
        .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
        .sort();
      const shown = names.slice(0, LIST_LIMIT).join("\n");
      return names.length > LIST_LIMIT ? `${shown}\n[${names.length - LIST_LIMIT} more]` : shown;
    }
    case "read_file": {
      const file = insideRoot(options.cwd, stringArg(call.args, "path"));
      if (!existsSync(file) || !statSync(file).isFile()) throw new Error("No such file.");
      return cut(readFileSync(file, "utf8"));
    }
    case "write_file": {
      const file = insideRoot(options.cwd, stringArg(call.args, "path"));
      const content = stringArg(call.args, "content");
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content);
      return `Wrote ${content.length} characters.`;
    }
    case "edit_file":
      return editFile(options.cwd, call.args);
    case "run_tests":
      return runTests(options);
    default:
      throw new Error(`Unknown tool "${call.name}". Tools: ${TOOL_NAMES.join(", ")}.`);
  }
}

/**
 * Replaces exactly one occurrence of old_text. Anything else changes nothing and says why.
 * A small model often copies the lines with different leading or trailing spaces, so when the exact
 * text is not found we match line by line, ignoring the spaces at both ends of each line. One match
 * replaces those whole lines; new_text is re-indented to the first matched line's indentation when
 * new_text's first line has less indentation than that. Zero or several matches change nothing.
 */
function editFile(cwd: string, args: Record<string, unknown>): string {
  const path = stringArg(args, "path");
  const oldText = stringArg(args, "old_text");
  const newText = stringArg(args, "new_text");
  const file = insideRoot(cwd, path);
  if (!existsSync(file) || !statSync(file).isFile()) {
    throw new Error(`No such file: ${path}. To create a new file use write_file.`);
  }
  const content = readFileSync(file, "utf8");
  // An empty old_text means "add at the end of the file" (a small model asks for this a lot).
  if (oldText === "") {
    writeFileSync(
      file,
      `${content}${content === "" || content.endsWith("\n") ? "" : "\n"}${newText}`,
    );
    return `Edited ${path}: added ${newText.length} characters at the end.`;
  }
  const at = content.indexOf(oldText);
  if (at === -1) {
    const edited = editIgnoringIndentation(content, oldText, newText);
    if (edited === undefined) {
      throw new Error(
        `old_text not found in ${path}; read_file it again and copy the exact lines.${missingLine(content, oldText)}${oneLineTip(oldText)}`,
      );
    }
    writeFileSync(file, edited);
    return `Edited ${path}: replaced the lines that match old_text (ignoring leading and trailing spaces).`;
  }
  const count = content.split(oldText).length - 1;
  if (count > 1) {
    throw new Error(`old_text appears ${count} times in ${path}; include more surrounding lines.`);
  }
  writeFileSync(file, content.slice(0, at) + newText + content.slice(at + oldText.length));
  return `Edited ${path}: replaced ${oldText.length} characters with ${newText.length}.`;
}

/** Several lines are easy to get wrong; one line from the file is not. */
function oneLineTip(oldText: string): string {
  const lines = oldText.split(/\r?\n/).filter((line) => line.trim() !== "");
  return lines.length > 1
    ? " Tip: use ONE line of the file as old_text, and put that line plus the lines you want to add in new_text."
    : "";
}

/**
 * Helps a model that made up a line: names the first line of old_text that is nowhere in the file and
 * the file line that looks most like it (shares the most pairs of neighbouring characters) with the
 * lines around it, so the model can copy real text. Says nothing when every line of old_text exists.
 */
function missingLine(content: string, oldText: string): string {
  const fileLines = content.split("\n").map((line) => line.trim());
  const have = new Set(fileLines);
  const line = oldText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l !== "" && !have.has(l));
  if (line === undefined) return "";
  const pairs = (text: string) => new Set([...text].slice(1).map((c, i) => text[i] + c));
  const wanted = pairs(line);
  let closest = -1;
  let best = 0;
  fileLines.forEach((candidate, i) => {
    const shared = [...pairs(candidate)].filter((p) => wanted.has(p)).length;
    if (shared > best) [best, closest] = [shared, i];
  });
  const missing = ` This line is not in the file: ${JSON.stringify(shorten(line, 100))}.`;
  if (closest < 0) return missing;
  // Show the real lines around the closest one, so the model can copy them exactly.
  const around = content
    .split("\n")
    .slice(Math.max(0, closest - 2), closest + 4)
    .map((text) => shorten(text, 120))
    .join("\n");
  // When the closest line is unique, hand the model a ready old_text to copy.
  const closestLine = fileLines[closest] ?? "";
  const unique = fileLines.filter((l) => l === closestLine).length === 1;
  const offer = unique
    ? `Try this as old_text (one line, copied from the file): ${JSON.stringify(closestLine)}; in new_text put that line followed by the lines you add.`
    : "";
  return `${missing} The closest place in the file is:\n${around}\n${offer}`;
}

/** The whitespace-tolerant fallback of editFile; undefined unless exactly one place matches. */
function editIgnoringIndentation(
  content: string,
  oldText: string,
  newText: string,
): string | undefined {
  const lines = content.split("\n");
  const found = findLines(lines, oldText);
  return found && replaceLines(lines, found.start, found.count, newText);
}

/** Where old_text's lines are, ignoring the spaces at both ends of each line; only when unique. */
function findLines(
  lines: readonly string[],
  oldText: string,
): { start: number; count: number } | undefined {
  const wanted = oldText.split(/\r?\n/).map((line) => line.trim());
  while (wanted.length > 0 && wanted[0] === "") wanted.shift();
  while (wanted.length > 0 && wanted[wanted.length - 1] === "") wanted.pop();
  if (wanted.length === 0) return undefined;
  const starts: number[] = [];
  for (let i = 0; i + wanted.length <= lines.length; i++) {
    if (wanted.every((line, k) => (lines[i + k] ?? "").trim() === line)) starts.push(i);
  }
  const start = starts[0];
  return starts.length === 1 && start !== undefined ? { start, count: wanted.length } : undefined;
}

/**
 * The file with `count` lines from `start` replaced by newText. newText is re-indented to the first
 * replaced line's indentation when its own first line has less.
 */
function replaceLines(
  lines: readonly string[],
  start: number,
  count: number,
  newText: string,
): string {
  const indentOf = (line: string) => /^[ \t]*/.exec(line)?.[0] ?? "";
  const fileIndent = indentOf(lines[start] ?? "");
  const replacement = newText.replace(/\r?\n$/, "").split(/\r?\n/);
  const newIndent = indentOf(replacement[0] ?? "");
  const added = newIndent.length < fileIndent.length ? fileIndent.slice(newIndent.length) : "";
  const shifted = replacement.map((line) => (line.trim() === "" ? line : added + line));
  return [...lines.slice(0, start), ...shifted, ...lines.slice(start + count)].join("\n");
}

/**
 * The syntax gate's second reading of an edit_file call whose literal result does not parse: old_text
 * was only the first line of a block that new_text restates (see restatedBlockEnds). Undefined when
 * no such reading parses.
 */
function restatedBlockEdit(before: string, args: Record<string, unknown>): string | undefined {
  const lines = before.split("\n");
  const newText = stringArg(args, "new_text");
  const found = findLines(lines, stringArg(args, "old_text"));
  if (!found) return undefined;
  for (const extra of restatedBlockEnds(lines, found.start + found.count, newText)) {
    const edited = replaceLines(lines, found.start, found.count + extra, newText);
    if (syntaxProblem(edited) === undefined) return edited;
  }
  return undefined;
}

async function runTests(options: AgentOptions): Promise<string> {
  const run = commandRunner(options.cwd, options.env);
  if (options.formatCommand) await formatWorktree(run, options.formatCommand);
  const result = await run(options.testCommand ?? "npm run test:unit");
  // Drop log noise (warnings, blank lines) so the failing test names and first errors fit.
  const lines = result.output
    .split(/\r?\n/)
    .filter((line) => line.trim() && !/\bWARN\b/.test(line));
  return cut(`Tests ${result.ok ? "passed" : "failed"}.\n${lines.slice(-60).join("\n")}`);
}

interface ChatReply {
  message?: {
    content?: string;
    tool_calls?: { function?: { name?: string; arguments?: unknown } }[];
  };
  prompt_eval_count?: number;
  eval_count?: number;
}

/** What an OpenAI-compatible chat completions endpoint answers (only the parts we read). */
interface OpenAiReply {
  choices?: { message?: { content?: string | null; tool_calls?: unknown[] } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

/** Retries after HTTP 429 or 503 (so at most 3 requests per turn): never wait forever. */
const MAX_RETRIES = 2;
const MAX_RETRY_WAIT_MS = 10_000;

/** Our messages (Ollama's shape) as an OpenAI-compatible endpoint wants them: ids link results to calls. */
function toOpenAiMessages(messages: ChatMessage[]): unknown[] {
  let counter = 0;
  let pending: string[] = [];
  return messages.map((message) => {
    if (message.role === "assistant" && message.tool_calls?.length) {
      pending = [];
      const tool_calls = message.tool_calls.map((raw) => {
        const call = raw as { id?: string; function?: { name?: string; arguments?: unknown } };
        const id = call.id || `call_${++counter}`;
        pending.push(id);
        const args = call.function?.arguments;
        return {
          ...call,
          id,
          type: "function",
          function: {
            ...call.function,
            arguments: typeof args === "string" ? args : JSON.stringify(args ?? {}),
          },
        };
      });
      return { role: "assistant", content: message.content, tool_calls };
    }
    if (message.role === "tool") {
      const id = pending.shift();
      // A call written as text has no id; its result goes back as a user message.
      return id
        ? { role: "tool", tool_call_id: id, content: message.content }
        : { role: "user", content: `Result of ${message.tool_name}:\n${message.content}` };
    }
    return { role: message.role, content: message.content };
  });
}

/**
 * One chat request to a hosted provider. HTTP 429 (too many requests) and 503 (service unavailable)
 * are retried at most MAX_RETRIES times after a short wait; then the stage fails with one plain
 * line. The key comes from the environment, goes only into the header and is cut out of any message.
 */
async function hostedChat(
  options: AgentOptions,
  provider: ProviderName,
  messages: ChatMessage[],
  deadline: number,
): Promise<ChatReply> {
  const { label, baseUrl } = PROVIDERS[provider];
  const key = options.resolveApiKey ? options.resolveApiKey(provider) : apiKeyFor(provider);
  const plain = (text: string) =>
    (key ? text.split(key).join("[key]") : text).replace(/\s+/g, " ").trim().slice(0, 300);
  const url = `${(options.baseUrl ?? baseUrl).replace(/\/+$/, "")}/chat/completions`;
  const body = JSON.stringify({
    model: options.model,
    messages: toOpenAiMessages(messages),
    tools: ollamaTools(options.readOnly),
  });
  for (let attempt = 0; ; attempt++) {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error(timedOut(options));
    let response: Response;
    try {
      response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body,
        signal: AbortSignal.timeout(left),
      });
    } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError")
        throw new Error(timedOut(options));
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`${label} is not reachable: ${plain(reason)}`);
    }
    if (response.ok) {
      const reply = (await response.json()) as OpenAiReply;
      const message = reply.choices?.[0]?.message;
      return {
        message: {
          content: message?.content ?? "",
          tool_calls: message?.tool_calls as NonNullable<ChatReply["message"]>["tool_calls"],
        },
        prompt_eval_count: reply.usage?.prompt_tokens,
        eval_count: reply.usage?.completion_tokens,
      };
    }
    const detail = plain(await response.text());
    const retryable = response.status === 429 || response.status === 503;
    if (!retryable || attempt >= MAX_RETRIES) {
      const tries = retryable ? ` after ${attempt + 1} tries` : "";
      throw new Error(`${label} answered HTTP ${response.status}${tries}: ${detail}`);
    }
    const asked = Number(response.headers.get("retry-after")) * 1000;
    const wait = Math.min(
      asked > 0 ? asked : (options.retryWaitMs ?? 2000) * (attempt + 1),
      MAX_RETRY_WAIT_MS,
      Math.max(left - 1, 0),
    );
    options.log(
      `${label} answered HTTP ${response.status}; retry ${attempt + 1} of ${MAX_RETRIES}`,
    );
    await new Promise((done) => setTimeout(done, wait));
  }
}

/**
 * What `runAgent` throws when the loop fails: the same message, plus the tokens used before the
 * failure (so the report can still show them) and, when the final check gave up, its problems.
 */
export class AgentError extends Error {
  usage: TokenUsage | null = null;
  /** The final check's problems, when the agent gave up after its repairs. */
  problems?: string;
  /** Claude Code only: turns taken before failing. */
  turns?: number;
  /** Claude Code only: session API (application programming interface) price in US dollars before failing. */
  apiPriceUsd?: number;
  /** Claude Code only: session identifier, so resumed session prices are not double-counted. */
  sessionId?: string;
}

interface UsageState {
  usage: TokenUsage;
  sawUsage: boolean;
}

/** Runs the loop and returns the model's final message with the tokens all turns used. */
export async function runAgent(options: AgentOptions): Promise<HarnessResult> {
  const state: UsageState = { usage: { input: 0, output: 0 }, sawUsage: false };
  try {
    return await agentLoop(options, state);
  } catch (error) {
    const failure =
      error instanceof AgentError
        ? error
        : new AgentError(error instanceof Error ? error.message : String(error), { cause: error });
    failure.usage = state.sawUsage ? state.usage : null;
    throw failure;
  }
}

async function agentLoop(options: AgentOptions, state: UsageState): Promise<HarnessResult> {
  const maxTurns = options.maxTurns ?? DEFAULT_MAX_TURNS;
  const provider = options.provider ?? "ollama";
  if (provider !== "ollama") {
    if (options.resolveApiKey) options.resolveApiKey(provider);
    else apiKeyFor(provider); // a missing key fails before any request
  }
  const deadline = Date.now() + options.timeoutMs;
  const messages: ChatMessage[] = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: options.prompt },
  ];
  let repairs = 0;
  let savedAFile = false;
  let askedToSave = false;
  const repeats = repeatedCallGuard();
  const cycles = editCycleGuard();
  const reads = readBeforeEditGuard();
  const contextNote = provider === "ollama" ? `, context ${NUM_CTX} tokens` : "";
  options.log(
    `agent start: ${PROVIDERS[provider].label}, model ${options.model}, up to ${maxTurns} turns${contextNote}, prompt ${options.prompt.length} characters`,
  );

  for (let turn = 1; turn <= maxTurns; turn++) {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error(timedOut(options));
    let reply: ChatReply;
    if (provider !== "ollama") {
      reply = await hostedChat(options, provider, messages, deadline);
    } else {
      try {
        const response = await fetch(`${options.host}/api/chat`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: options.model,
            messages,
            tools: ollamaTools(options.readOnly),
            stream: false,
            // Temperature 0: the model always picks its most likely word, so the same issue gives
            // the same result on every run.
            options: { num_ctx: NUM_CTX, temperature: 0 },
          }),
          signal: AbortSignal.timeout(left),
        });
        if (!response.ok) {
          throw new Error(
            `Ollama answered HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`,
          );
        }
        reply = (await response.json()) as ChatReply;
      } catch (error) {
        if (error instanceof Error && error.name === "TimeoutError")
          throw new Error(timedOut(options));
        throw error;
      }
    }
    if (reply.prompt_eval_count !== undefined || reply.eval_count !== undefined) {
      state.sawUsage = true;
      state.usage.input += reply.prompt_eval_count ?? 0;
      state.usage.output += reply.eval_count ?? 0;
    }

    const content = reply.message?.content ?? "";
    let calls: ToolCall[] = (reply.message?.tool_calls ?? []).flatMap((c) =>
      c.function?.name ? [{ name: c.function.name, args: readArgs(c.function.arguments) }] : [],
    );
    const fromText = calls.length === 0 ? parseTextToolCalls(content) : [];
    calls = calls.length > 0 ? calls : fromText;
    options.log(
      `turn ${turn}: ${reply.prompt_eval_count ?? "?"} tokens in, ${reply.eval_count ?? "?"} out, ` +
        (calls.length === 0
          ? `final answer (${content.length} characters)`
          : `${calls.length} tool call(s)${fromText.length > 0 ? " (written as text)" : ""}`),
    );

    options.log(`  assistant: ${shorten(content.trim().replace(/\s+/g, " "), 500) || "(empty)"}`);

    if (calls.length === 0) {
      const saveAsk = saveRepairMessage(options.mustWriteFile, savedAFile, askedToSave);
      if (saveAsk) {
        askedToSave = true;
        options.log(`  no file was saved; asking once more: ${saveAsk}`);
        messages.push({ role: "assistant", content }, { role: "user", content: saveAsk });
        continue;
      }
      const problems = await options.finalCheck?.();
      if (problems) {
        const summary = shorten(problems.replace(/\s+/g, " "), 300);
        if (repairs >= MAX_REPAIRS) {
          options.log(
            `  final check still found problems after ${MAX_REPAIRS} repairs; giving up: ${summary}`,
          );
          const failure = new AgentError(
            `The result still has problems after ${MAX_REPAIRS} repairs:\n${problems}`,
          );
          failure.problems = problems;
          throw failure;
        }
        options.log(
          `  final check found problems (repair ${repairs + 1} of ${MAX_REPAIRS}): ${summary}`,
        );
        repairs++;
        messages.push(
          { role: "assistant", content },
          { role: "user", content: compileRepairMessage(problems) },
        );
        continue;
      }
      return { message: content.trim(), usage: state.sawUsage ? state.usage : null };
    }

    messages.push({
      role: "assistant",
      content,
      ...(fromText.length > 0 ? {} : { tool_calls: reply.message?.tool_calls }),
    });
    for (const call of calls) {
      let result: string;
      if (repeats.isRepeat(call)) {
        result = REPEAT_NUDGE;
      } else {
        let failed = false;
        try {
          result = await runWithGuards(call, options, cycles, reads);
          if (call.name === "write_file" || call.name === "edit_file") savedAFile = true;
        } catch (error) {
          result = `Error: ${error instanceof Error ? error.message : String(error)}`;
          failed = true;
        }
        if (!failed && !reportsFailure(call.name, result)) repeats.record(call);
        else if (repeats.failed(call)) result += failedAgain(call.name);
      }
      options.log(
        `  tool ${call.name}(${shorten(JSON.stringify(call.args))}) -> ${result.length} characters: ${shorten(result.replace(/\s+/g, " "), 300)}`,
      );
      messages.push({ role: "tool", tool_name: call.name, content: result });
    }
  }
  const used = state.sawUsage ? `${state.usage.input} in, ${state.usage.output} out` : "unknown";
  throw new Error(
    `The agent stopped after reaching its limit of ${maxTurns} turns (tokens used: ${used}).`,
  );
}

function shorten(text: string, max = 120): string {
  return text.length <= max ? text : `${text.slice(0, max)}...`;
}

function timedOut(options: AgentOptions): string {
  const minutes = Number((options.timeoutMs / 60_000).toFixed(2));
  const label = PROVIDERS[options.provider ?? "ollama"].label;
  return `The ${label} agent timed out after ${minutes} minutes and was stopped.`;
}
