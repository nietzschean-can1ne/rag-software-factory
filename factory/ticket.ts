import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";

const run = promisify(execFile);

const RawIssue = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  /** GitHub's label for who wrote it: OWNER, MEMBER, COLLABORATOR, CONTRIBUTOR, NONE ... */
  authorAssociation: z.string(),
  body: z
    .string()
    .nullable()
    .transform((body) => body ?? ""),
});
export type RawIssue = z.infer<typeof RawIssue>;

/** Reads an issue through the GitHub command line. The issue text is data: it never reaches a shell. */
export async function fetchIssue(number: number): Promise<RawIssue> {
  if (!Number.isInteger(number) || number <= 0) throw new Error(`Bad issue number: ${number}`);
  try {
    // `gh issue view --json` has no author-role field, so read the REST (Representational State
    // Transfer) issue and rename its `author_association` to the name used here.
    const { stdout } = await run("gh", [
      "api",
      `repos/{owner}/{repo}/issues/${number}`,
      "--jq",
      "{number, title, body, authorAssociation: .author_association}",
    ]);
    return RawIssue.parse(JSON.parse(stdout));
  } catch (error) {
    const detail = error instanceof Error ? error.message.split("\n")[0] : String(error);
    throw new Error(
      `Could not read issue #${number} with the GitHub command line (gh): ${detail}. Is gh installed and are you signed in (gh auth login)?`,
    );
  }
}

/** Section headings of .github/ISSUE_TEMPLATE/factory-feature.yml, as GitHub renders them. */
const HEADINGS = {
  summary: "Summary",
  usage: "Usage example",
  acceptance: "Acceptance criteria",
  acceptanceTest: "Acceptance test (Vitest code)",
  files: "Files hint",
  outOfScope: "Out of scope",
  dependencies: "Dependencies",
} as const;

export const TicketSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  summary: z.string().min(1, "Summary is empty"),
  usage: z.string().min(1, "Usage example is empty"),
  acceptance: z
    .string()
    .min(1, "Acceptance criteria are empty")
    .refine(
      (text) =>
        /^\s*Given\b/im.test(text) && /^\s*When\b/im.test(text) && /^\s*Then\b/im.test(text),
      {
        message: "Acceptance criteria need Given, When and Then lines",
      },
    ),
  acceptanceTest: z
    .string()
    .min(1, "Acceptance test is empty")
    .refine((code) => /\b(it|test)\s*\(/.test(code), {
      message: "Acceptance test has no it(...) or test(...) block",
    }),
  files: z.array(z.string()),
  outOfScope: z.string(),
  allowDependencies: z.boolean(),
});
export type Ticket = z.infer<typeof TicketSchema>;

export type TicketResult = { ok: true; ticket: Ticket } | { ok: false; problems: string[] };

/** Splits "### Heading" sections out of an Issue Form body. */
function sections(body: string): Map<string, string> {
  const found = new Map<string, string>();
  const parts = body.replace(/\r\n/g, "\n").split(/^### +(.+?) *$/m);
  for (let i = 1; i + 1 < parts.length; i += 2) {
    const text = (parts[i + 1] ?? "").trim();
    found.set((parts[i] ?? "").trim(), text === "_No response_" ? "" : text);
  }
  return found;
}

function stripFence(code: string): string {
  const match = code.match(/^```[^\n]*\n([\s\S]*?)\n```\s*$/);
  return (match?.[1] ?? code).trim();
}

/** The acceptance test in a ticket is run as code on the student's machine, so only trusted authors count. */
const TRUSTED_AUTHORS = ["OWNER", "MEMBER", "COLLABORATOR"];

export function parseTicket(issue: RawIssue): TicketResult {
  if (!TRUSTED_AUTHORS.includes(issue.authorAssociation)) {
    return {
      ok: false,
      problems: [
        `Issue author is "${issue.authorAssociation}": only the repository owner or collaborators may write tickets, because the acceptance test in a ticket runs as code on this computer`,
      ],
    };
  }
  const found = sections(issue.body);
  const problems: string[] = [];
  for (const heading of Object.values(HEADINGS)) {
    if (!found.has(heading)) problems.push(`Missing section "${heading}"`);
  }
  if (problems.length > 0) return { ok: false, problems };
  const get = (heading: string) => found.get(heading) ?? "";
  const parsed = TicketSchema.safeParse({
    number: issue.number,
    title: issue.title,
    summary: get(HEADINGS.summary),
    usage: get(HEADINGS.usage),
    acceptance: get(HEADINGS.acceptance),
    acceptanceTest: stripFence(get(HEADINGS.acceptanceTest)),
    files: get(HEADINGS.files)
      .split(/[,\n]/)
      .map((file) => file.trim())
      .filter(Boolean),
    outOfScope: get(HEADINGS.outOfScope),
    allowDependencies: /^- \[x\]/im.test(get(HEADINGS.dependencies)),
  });
  if (!parsed.success)
    return { ok: false, problems: parsed.error.issues.map((issue) => issue.message) };
  return { ok: true, ticket: parsed.data };
}
