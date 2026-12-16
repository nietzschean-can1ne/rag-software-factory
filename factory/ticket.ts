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
