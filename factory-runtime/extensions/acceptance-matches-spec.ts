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

/** The exact strings and status codes a test file asserts. Empty strings and MIME types are not counted. */
export function assertedLiterals(code: string): string[] {
  const found = new Set<string>();
  for (const match of code.matchAll(STRING_ASSERTION)) {
    const text = (match[1] ?? match[2] ?? match[3] ?? "").replace(/\\(.)/g, "$1");
    if (text.trim() !== "" && !PROTOCOL_STRING.test(text)) found.add(text);
  }
  for (const match of code.matchAll(STATUS_ASSERTION)) found.add(match[1] as string);
  return [...found];
}

/** The literals of `code` that appear in neither `ticket` nor `spec`. */
export function literalsMissingFromSpec(code: string, ticket: string, spec: string): string[] {
  const known = normalise(`${ticket}\n${spec}`);
  return assertedLiterals(code).filter((literal) => !known.includes(normalise(literal)));
}

export async function acceptanceMatchesSpec(ctx: CheckContext): Promise<Result> {
  const path = acceptancePath(ctx.issueNumber);
  const file = join(ctx.cwd, path);
  if (!existsSync(file)) return { ok: false, output: `${path} does not exist.` };
  const missing = literalsMissingFromSpec(
    readFileSync(file, "utf8"),
    ctx.ticketText ?? "",
    ctx.spec ?? "",
  );
  if (missing.length === 0) return { ok: true, output: "" };
  const list = missing.map((literal) => `  - ${JSON.stringify(literal)}`).join("\n");
  return {
    ok: false,
    output: `The test asserts exact text or status codes that neither the ticket nor the spec states:\n${list}\nThe implementer cannot know these, so do not invent them. Check only what the ticket or the spec says (an exact message or status code only when it is stated; otherwise check that the field exists, or that the status is a 4xx).`,
  };
}
