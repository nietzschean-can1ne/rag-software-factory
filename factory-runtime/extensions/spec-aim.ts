import type { CheckContext } from "../checks.ts";

/**
 * Our own addition to the Open Factory Spec, not part of it: the check "spec-aim", run on the spec
 * stage (triage) after the model wrote its spec. It is code, not a model, and it looks for the
 * mistakes that made run 15 fail (plain issue 22):
 *   - a "Where to change it" line without a file path and a function;
 *   - a line that points at a function (or at a file with no named function) that a test pins to
 *     its exact output, so changing it breaks that test;
 *   - a surface the issue names (the chat page, a route, the database lookup) that no line covers.
 * A problem gives the model one repair turn with the exact problem. If the second spec is still
 * wrong the run goes on (the check is "soft", see SOFT_CHECKS in stage.ts) and the comment says so.
 * An answer that is only questions has no spec, so it passes.
 */

type Result = { ok: boolean; output: string };

/** What the issue's words point at, and the file a spec line must name for it. */
const SURFACES: { name: string; words: RegExp; file: RegExp }[] = [
  {
    name: "the chat page",
    words: /\b(?:chat page|web page|page|link|clickable|button|screen)\b/i,
    file: /^public\//,
  },
  { name: "the route", words: /\b(?:route|endpoint)\b|\/api\//i, file: /^src\/server\.ts$/ },
  {
    name: "the database lookup",
    words: /\b(?:database|look ?-?up|stored)\b/i,
    file: /^src\/store\.ts$/,
  },
];

export function whereLines(spec: string): string[] {
  return spec
    .split("\n")
    .filter((line) => /where to change it\s*:/i.test(line))
    .map((line) => line.replace(/^.*where to change it\s*:/i, "").trim());
}

/** The problems of a spec, in plain words with the fix; empty when it is fine. */
export function specAimProblems(
  spec: string,
  ticket: string,
  facts: NonNullable<CheckContext["facts"]>,
): string[] {
  const problems: string[] = [];
  const lines = whereLines(spec);
  const paths = facts.files.map((file) => file.path);
  const mentioned = new Set<string>();
  for (const line of lines) {
    const file = facts.files.find((entry) => line.includes(entry.path));
    if (!file) {
      problems.push(
        `"Where to change it: ${line}" names no file. Write a path from the facts (${paths.join(", ")}) and the function in it.`,
      );
      continue;
    }
    mentioned.add(file.path);
    const named = file.functions.filter((fn) => new RegExp(`\\b${fn.name}\\b`).test(line));
    const pinned = facts.pinned.filter((p) => p.file === file.path);
    const hit = named.map((fn) => pinned.find((p) => p.functionName === fn.name)).find(Boolean);
    if (hit) {
      problems.push(
        `"Where to change it: ${line}" points at \`${hit.functionName}\`, but test ${hit.testFile} "${hit.testName}" checks its exact output, so it must not change. Point at another function, or at the route handler in src/server.ts.`,
      );
    } else if (named.length === 0 && !file.path.endsWith(".html")) {
      const names = file.functions.map((fn) => fn.name).join(", ");
      problems.push(
        `"Where to change it: ${line}" names ${file.path} but no function. Name the function (${names || "none is exported: say which one you add"}).${pinned.length > 0 ? ` Do not pick one the facts say a test checks exactly (${pinned.map((p) => p.functionName).join(", ")}).` : ""}`,
      );
    }
  }
  for (const surface of SURFACES) {
    const target = paths.filter((path) => surface.file.test(path));
    if (target.length === 0 || !surface.words.test(ticket)) continue;
    if (target.some((path) => mentioned.has(path))) continue;
    problems.push(
      `The issue talks about ${surface.name}, but no "Where to change it" line names ${target.join(" or ")}. Add a behavior that covers it.`,
    );
  }
  return problems;
}

export async function specAim(ctx: CheckContext): Promise<Result> {
  if (!ctx.spec || !ctx.facts) return { ok: true, output: "" };
  const problems = specAimProblems(ctx.spec, ctx.ticketText ?? "", ctx.facts);
  if (problems.length === 0) return { ok: true, output: "" };
  return {
    ok: false,
    output: `Your spec has problems. Write the whole answer again ("ready", then the spec) with these fixed and everything else kept:\n${problems.map((p) => `- ${p}`).join("\n")}`,
  };
}
