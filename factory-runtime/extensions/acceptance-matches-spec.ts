import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CheckContext } from "../checks.ts";
import { acceptancePath } from "./acceptance-test.ts";

/**
 * Our own addition to the Open Factory Spec, not part of it: the check "acceptance-test-matches-spec",
 * run after write-tests. The test writer (a small model) tends to invent exact messages and status
 * codes the ticket never states, and the implementer then has to guess them. So an exact string or
 * status code the test asserts must appear in the ticket text or in the spec the first stage wrote
 * (a fact only the ticket and the spec can supply). It is a plain text search, not a model.
 */

type Result = { ok: boolean; output: string };

/** An assertion on a literal: `.toBe("x")`, `.toEqual('x')`, `.toContain(\`x\`)`, `.toBe(404)`. */
const STRING_ASSERTION =
  /\.\s*(?:toBe|toEqual|toStrictEqual|toContain|toMatch)\s*\(\s*(?:"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`([^`$\n]*)`)\s*\)/g;
const STATUS_ASSERTION = /\.\s*(?:toBe|toEqual|toStrictEqual)\s*\(\s*([1-5]\d\d)\s*\)/g;
/** Content types and similar are part of how HTTP works, not something a ticket states. */
const PROTOCOL_STRING = /^[a-z]+\/[a-z0-9.+-]+(?:;.*)?$/i;

function normalise(text: string): string {
  return text.replace(/\s+/g, " ").toLowerCase();
}

/** True when the matcher at `index` is preceded by `.not.` (a negated assertion). */
function isNegated(code: string, index: number): boolean {
  const before = code.slice(Math.max(0, index - 20), index);
  return /\.\s*not\s*$/.test(before);
}

/** Returns the inner expression of `expect(...)` immediately before `index`, or null if none. */
function precedingExpectSubject(code: string, index: number): string | null {
  let i = index - 1;
  while (i >= 0 && /\s/.test(code[i] as string)) i--;
  if (i < 0 || code[i] !== ")") return null;
  let depth = 1;
  const end = i;
  for (i--; i >= 0; i--) {
    const ch = code[i] as string;
    if (ch === ")") depth++;
    else if (ch === "(" && --depth === 0) {
      const before = code.slice(Math.max(0, i - 20), i);
      return /\bexpect\s*$/.test(before) ? code.slice(i + 1, end).trim() : null;
    }
  }
  return null;
}

/** The exact strings and status codes a test file asserts. Empty strings, MIME (Multipurpose Internet Mail Extensions) types, negated assertions and HTTP (Hypertext Transfer Protocol) 200 are not counted. */
export function assertedLiterals(code: string): string[] {
  const found = new Set<string>();
  for (const match of code.matchAll(STRING_ASSERTION)) {
    if (isNegated(code, match.index)) continue;
    const text = (match[1] ?? match[2] ?? match[3] ?? "").replace(/\\(.)/g, "$1");
    if (text.trim() !== "" && !PROTOCOL_STRING.test(text)) found.add(text);
  }
  for (const match of code.matchAll(STATUS_ASSERTION)) {
    if (isNegated(code, match.index)) continue;
    const status = match[1] as string;
    if (status === "200") continue;
    const subject = precedingExpectSubject(code, match.index);
    if (!subject || !/status/i.test(subject)) continue;
    found.add(status);
  }
  return [...found];
}

/** The literals of `code` that appear in neither `ticket` nor `spec`. */
export function literalsMissingFromSpec(code: string, ticket: string, spec: string): string[] {
  const known = normalise(`${ticket}\n${spec}`);
  return assertedLiterals(code).filter((literal) => !known.includes(normalise(literal)));
}

/** The strings the ticket or the spec quotes (in backticks or double quotes): the ones a test may assert. */
export function allowedStrings(ticket: string, spec: string): string[] {
  const found = new Set<string>();
  for (const match of `${ticket}\n${spec}`.matchAll(/`([^`\n]{1,80})`|"([^"\n]{1,80})"/g)) {
    const text = (match[1] ?? match[2] ?? "").trim();
    // Not code, not a placeholder ("..."), not a JSON object, not a path.
    if (text === "" || /\.\.\.|[{}()=;]|^[\w./-]+\.\w+$|^[/#]/.test(text)) continue;
    found.add(text);
  }
  return [...found].slice(0, 8);
}

/** The `expect(...)` subject of the assertion that holds `literal`, so the fix can be copied as it is. */
function subjectOf(code: string, literal: string): string {
  for (const line of code.split("\n")) {
    if (!line.includes(literal)) continue;
    const match =
      /expect\((.*?)\)\s*\.\s*(?:not\s*\.\s*)?(?:toBe|toEqual|toStrictEqual|toContain|toMatch)\s*\(/.exec(
        line,
      );
    if (match) return match[1] as string;
  }
  return "the value";
}

/** One invented literal, and the exact line to write instead. */
function replacement(code: string, literal: string, allowed: string[]): string {
  const subject = subjectOf(code, literal);
  if (/^[1-5]\d\d$/.test(literal)) {
    if (literal.startsWith("2")) {
      return `  - status code ${literal}: replace it with \`expect(${subject}).toBeGreaterThanOrEqual(200); expect(${subject}).toBeLessThan(300);\` (assert only that it is a success status).`;
    }
    if (literal.startsWith("4") || literal.startsWith("5")) {
      return `  - status code ${literal}: replace it with \`expect(${subject}).toBeGreaterThanOrEqual(400);\` (assert only that it is an error status).`;
    }
    return `  - status code ${literal}: assert a specific status code only when the issue or spec states it.`;
  }
  const options =
    allowed.length > 0
      ? ` Or use exactly one of the strings the issue or spec states: ${allowed.map((a) => JSON.stringify(a)).join(", ")}.`
      : "";
  return `  - ${JSON.stringify(literal)}: replace the assertion with \`expect(${subject}).toBeDefined();\` (assert only that the field exists).${options}`;
}

export async function acceptanceMatchesSpec(ctx: CheckContext): Promise<Result> {
  const path = acceptancePath(ctx.issueNumber);
  const file = join(ctx.cwd, path);
  if (!existsSync(file)) return { ok: false, output: `${path} does not exist.` };
  const code = readFileSync(file, "utf8");
  const ticket = ctx.ticketText ?? "";
  const spec = ctx.spec ?? "";
  const missing = literalsMissingFromSpec(code, ticket, spec);
  if (missing.length === 0) return { ok: true, output: "" };
  const allowed = allowedStrings(ticket, spec);
  const fixes = missing.map((literal) => replacement(code, literal, allowed)).join("\n");
  return {
    ok: false,
    output: `The test asserts exact text or status codes that appear in neither the issue nor the spec:\n${fixes}`,
  };
}
