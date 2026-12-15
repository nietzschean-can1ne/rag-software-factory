import type { RawIssue } from "../factory/ticket.ts";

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
