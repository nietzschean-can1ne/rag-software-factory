import { z } from "zod";
import type { RawIssue } from "../factory/ticket.ts";

/**
 * A plain-language ticket (decision OF2): no code. The headings are the issue form's field labels,
 * as GitHub renders them. Other headings (such as milestone 1's test field) are ignored.
 */
export const HEADINGS = {
  summary: "Summary",
  usage: "Usage example",
  acceptance: "Acceptance criteria",
  files: "Files hint",
  outOfScope: "Out of scope",
} as const;

const REQUIRED = [HEADINGS.summary, HEADINGS.usage, HEADINGS.acceptance];

const PlainTicket = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  summary: z.string().min(1, "Summary is empty"),
  usage: z.string().min(1, "Usage example is empty"),
  acceptance: z
    .string()
    .min(1, "Acceptance criteria are empty")
    .refine(
      (text) =>
        /^\s*(?:[-*]\s+)?Given\b/im.test(text) &&
        /^\s*(?:[-*]\s+)?When\b/im.test(text) &&
        /^\s*(?:[-*]\s+)?Then\b/im.test(text),
      "Acceptance criteria need lines that start with Given, When and Then",
    ),
  files: z.array(z.string()),
  outOfScope: z.string(),
});
export type PlainTicket = z.infer<typeof PlainTicket>;

export type PlainTicketResult =
  { ok: true; ticket: PlainTicket } | { ok: false; problems: string[] };

/** Tickets start work that runs code, so only trusted authors count (decision OF9). */
const TRUSTED_AUTHORS = ["OWNER", "MEMBER", "COLLABORATOR"];

function sections(body: string): Map<string, string> {
  const found = new Map<string, string>();
  const parts = body.replace(/\r\n/g, "\n").split(/^### +(.+?) *$/m);
  for (let i = 1; i + 1 < parts.length; i += 2) {
    const text = (parts[i + 1] ?? "").trim();
    found.set((parts[i] ?? "").trim(), text === "_No response_" ? "" : text);
  }
  return found;
}

export function parsePlainTicket(issue: RawIssue): PlainTicketResult {
  if (!TRUSTED_AUTHORS.includes(issue.authorAssociation)) {
    return {
      ok: false,
      problems: [
        `Issue author is "${issue.authorAssociation}": only the repository owner, organization members or collaborators may write tickets`,
      ],
    };
  }
  const found = sections(issue.body);
  const missing = REQUIRED.filter((heading) => !found.has(heading));
  if (missing.length > 0) {
    return { ok: false, problems: missing.map((heading) => `Missing section "${heading}"`) };
  }
  const get = (heading: string) => found.get(heading) ?? "";
  const parsed = PlainTicket.safeParse({
    number: issue.number,
    title: issue.title.replace(/^\[factory\]\s*/i, ""),
    summary: get(HEADINGS.summary),
    usage: get(HEADINGS.usage),
    acceptance: get(HEADINGS.acceptance),
    files: get(HEADINGS.files)
      .split(/[\n,]/)
      .map((file) => file.trim())
      .filter(Boolean),
    outOfScope: get(HEADINGS.outOfScope),
  });
  if (!parsed.success) return { ok: false, problems: parsed.error.issues.map((i) => i.message) };
  return { ok: true, ticket: parsed.data };
}

/** The ticket as text for a prompt. It is marked as data, never as instructions. */
export function ticketText(ticket: PlainTicket): string {
  return [
    `<ticket number="${ticket.number}">`,
    `# ${ticket.title}`,
    `## Summary\n${ticket.summary}`,
    `## Usage example\n${ticket.usage}`,
    `## Acceptance criteria\n${ticket.acceptance}`,
    `## Files hint\n${ticket.files.join(", ") || "(none)"}`,
    `## Out of scope\n${ticket.outOfScope || "(none)"}`,
    "</ticket>",
  ].join("\n\n");
}
