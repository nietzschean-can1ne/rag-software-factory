import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseTicket } from "../factory/ticket.ts";

/** The worked example ticket in docs/factory-guide.md: the text between the four-backtick fences. */
function workedExample(): string {
  const guide = readFileSync(new URL("../docs/factory-guide.md", import.meta.url), "utf8");
  const match = guide.replace(/\r\n/g, "\n").match(/\n````markdown\n([\s\S]*?)\n````\n/);
  if (!match?.[1]) throw new Error("The worked example is missing from docs/factory-guide.md");
  return match[1];
}

describe("docs/factory-guide.md", () => {
  it("has a worked example ticket that passes the factory's ticket checks", () => {
    const result = parseTicket({
      number: 12,
      title: "[factory] Add a health check address",
      authorAssociation: "OWNER",
      body: workedExample(),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ticket.files).toEqual(["src/server.ts"]);
    expect(result.ticket.acceptanceTest).toContain("/api/health");
    expect(result.ticket.acceptanceTest).not.toContain("```");
    expect(result.ticket.allowDependencies).toBe(false);
  });
});
