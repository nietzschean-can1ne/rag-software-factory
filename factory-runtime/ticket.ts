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

/**
 * A plain-language ticket (decisions OF2 and OF10): any title and any body, written in ordinary
 * words with no form, no headings and no code. Whether it has enough detail is the triage stage's
 * decision, not a parser's: triage lists what is missing and the factory posts that on the issue.
 */
export interface PlainTicket {
  number: number;
  title: string;
  body: string;
}

export type PlainTicketResult =
  { ok: true; ticket: PlainTicket } | { ok: false; problems: string[] };

/** Tickets start work that runs code, so only trusted authors count (decision OF9). */
export const TRUSTED_AUTHORS = ["OWNER", "MEMBER", "COLLABORATOR"];

export function parsePlainTicket(issue: RawIssue): PlainTicketResult {
  if (!TRUSTED_AUTHORS.includes(issue.authorAssociation)) {
    return {
      ok: false,
      problems: [
        `Issue author is "${issue.authorAssociation}": only the repository owner, organization members or collaborators may write tickets`,
      ],
    };
  }
  return {
    ok: true,
    ticket: {
      number: issue.number,
      title: issue.title.trim(),
      body: issue.body.replace(/\r\n/g, "\n").trim(),
    },
  };
}

/**
 * The ticket as text for a prompt. It is marked as data, never as instructions, and the closing
 * tag is defused so the issue text cannot end the data block early.
 */
export function ticketText(ticket: PlainTicket): string {
  const data = `# ${ticket.title}\n\n${ticket.body || "(the issue has no description)"}`;
  return [
    `<ticket number="${ticket.number}">`,
    data.replaceAll("</ticket", "<\\/ticket"),
    "</ticket>",
  ].join("\n\n");
}
