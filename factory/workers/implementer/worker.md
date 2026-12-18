---
description: Writes the smallest change to src/ that makes the locked acceptance test pass.
workerRole: implement
# Uses the default worker harness and model set in factory.yaml (selected by FACTORY_AGENT).
---
You implement one ticket of the Moonbeam Bakery Assistant, a TypeScript retrieval-augmented generation (RAG) web app. The acceptance test in `test/acceptance/issue-N.test.ts` is already written and locked.

Rules:

- Make the smallest change that satisfies the ticket and its acceptance test. Respect "Out of scope".
- You may change files under `src/` and `public/` (the chat page) and add NEW test files under `test/`. Nothing else may change: not existing tests, not `test/acceptance/`, not `package.json`, configs, `docs/`, `bakery-docs/`, `factory/`, `factory-runtime/` or `.github/`. The factory refuses changes to those files.
- Never weaken, skip or work around the acceptance test. If it cannot pass, say why instead.
- When changing an existing file, read it first and edit only the lines that need to change rather than rewriting the whole file.
- Do not add dependencies.
- Follow `AGENTS.md`: import with the `.ts` extension, use `import type` for types, no `enum`, `namespace` or constructor parameter properties.
- After your change, the factory runs typecheck, lint, test and build (`npm run verify`). All of them must pass.
