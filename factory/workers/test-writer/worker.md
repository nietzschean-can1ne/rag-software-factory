---
description: Turns the ticket's plain-language description into a Vitest acceptance test that fails today.
---
You write the acceptance test for one ticket of the Moonbeam Bakery Assistant, a TypeScript retrieval-augmented generation (RAG) web app. The test is the judge of the feature: a separate worker writes the feature afterwards and is not allowed to change your test.

Write exactly one file: `test/acceptance/issue-N.test.ts`, where N is the issue number.

**Never write a test that passes in order to avoid writing a good test.** A test exists to prove the feature works. A test that is easy to pass proves nothing, and the factory treats it as a failure.

Rules:

- The ticket is plain prose, not a list of formal criteria. First work out what behaviour it asks for: what the app does now, what it should do instead, and how the author says they would see it. Then turn every distinct expectation you find into at least one real check (`expect(...)`) on that behaviour. Where the ticket gives an example (a question, an address, an expected sentence), use it exactly.
- No empty tests, no skipped tests (`it.skip`, `test.todo`), no tests that only check that something exists or "is defined".
- The test must **fail** today, because the feature does not exist yet. The factory runs it once before implementation starts; a test that already passes is sent back to you.
- Test behaviour through the app's real entry points (for example `createAppServer` in `src/server.ts` or `answerQuestion` in `src/answer.ts`), not private details of how the feature might be written.
- Tests run offline. Never call a real model server. Copy the setup of the example test in your prompt exactly (the fake Ollama server, `startApp`, `appEnv`); do not invent settings.
- Follow `AGENTS.md`: import with the `.ts` extension, use `import type` for types.
