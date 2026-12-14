import { describe, expect, it } from "vitest";
import { parseTicket } from "../factory/ticket.ts";
import { GOOD_BODY } from "./helpers/ticketBody.ts";

describe("parseTicket", () => {
  it("parses a complete Issue Form body", () => {
    const result = parseTicket({
      number: 7,
      title: "Greeting",
      authorAssociation: "OWNER",
      body: GOOD_BODY,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ticket.summary).toBe("As a customer I want a greeting.");
    expect(result.ticket.acceptanceTest).toContain('it("greets"');
    expect(result.ticket.acceptanceTest).not.toContain("```");
    expect(result.ticket.files).toEqual(["src/greet.ts", "src/other.ts"]);
    expect(result.ticket.outOfScope).toBe("");
    expect(result.ticket.allowDependencies).toBe(false);
  });

  it("reads a ticked dependencies box and CRLF line endings", () => {
    const body = GOOD_BODY.replace("- [ ]", "- [x]").replace(/\n/g, "\r\n");
    const result = parseTicket({ number: 7, title: "t", authorAssociation: "OWNER", body });
    expect(result.ok && result.ticket.allowDependencies).toBe(true);
  });

  it("rejects a body with missing sections and names them", () => {
    const result = parseTicket({
      number: 8,
      title: "t",
      authorAssociation: "OWNER",
      body: "### Summary\n\nOnly this",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems).toContain('Missing section "Usage example"');
    expect(result.problems).toContain('Missing section "Acceptance test (Vitest code)"');
  });

  it("rejects empty fields and malformed criteria or tests", () => {
    const body = GOOD_BODY.replace(
      "Given the app\nWhen I greet\nThen I get a greeting",
      "just do it",
    )
      .replace(/it\("greets".*\n/, "")
      .replace("As a customer I want a greeting.", "_No response_");
    const result = parseTicket({ number: 9, title: "t", authorAssociation: "OWNER", body });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems).toEqual(
      expect.arrayContaining([
        "Summary is empty",
        "Acceptance criteria need Given, When and Then lines",
        "Acceptance test has no it(...) or test(...) block",
      ]),
    );
  });

  it("rejects an issue written by someone who is not the owner or a collaborator", () => {
    const result = parseTicket({
      number: 7,
      title: "t",
      authorAssociation: "NONE",
      body: GOOD_BODY,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problems[0]).toContain("only the repository owner");
  });

  it("treats an empty body as incomplete", () => {
    expect(parseTicket({ number: 1, title: "t", authorAssociation: "OWNER", body: "" }).ok).toBe(
      false,
    );
  });
});
