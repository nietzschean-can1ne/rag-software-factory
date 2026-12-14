export const GOOD_BODY = `### Summary

As a customer I want a greeting.

### Usage example

npm run ask "hi"

### Acceptance criteria

Given the app
When I greet
Then I get a greeting

### Acceptance test (Vitest code)

\`\`\`typescript
import { expect, it } from "vitest";
it("greets", () => expect(1).toBe(1));
\`\`\`

### Files hint

src/greet.ts, src/other.ts

### Out of scope

_No response_

### Dependencies

- [ ] Allow adding new dependencies (otherwise a ticket that needs one is handed back to a human)
`;
