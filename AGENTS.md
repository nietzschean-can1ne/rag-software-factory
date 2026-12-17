# AGENTS.md - guide for coding agents

Moonbeam Bakery Assistant: a small TypeScript retrieval-augmented generation (RAG) web app. A customer asks a question; the app finds the most relevant passages in `bakery-docs/` and has a model (Gemini by default, Ollama optional) answer from them, showing its sources. `README.md` explains the concepts for students; this file is the quick map for agents.

## Commands

| Command                                                   | What it does                                                    |
| --------------------------------------------------------- | --------------------------------------------------------------- |
| `npm run verify`                                          | **Run this before you finish.** typecheck + lint + test + build |
| `npm run open-factory -- <issue#> --unsandboxed`          | The Open Factory Spec (OFS) runtime on a personal computer (needs Ollama running with `qwen2.5-coder:14b`; humans only). In normal use the self-hosted GitHub Actions runner runs it (`GITHUB_ACTIONS=true`, so `--unsandboxed` is not needed there) |
| `npm test`                                                | `test:unit`, then the browser test and a screenshot gallery (`screenshots/<branch>-<commit>/index.html`, opened locally unless `CI` (continuous integration, the automatic checks on GitHub) or `NO_OPEN` is set); needs `npx playwright install chromium` |
| `npm run test:unit`                                       | Vitest, fast and offline (fake Gemini and Ollama servers); what `verify` and the CI `check` job run |
| `npm run test:browser`                                    | Playwright browser test only; real Gemini if `GEMINI_API_KEY` is set, else fake |
| `npm run typecheck`                                       | `tsc --noEmit`                                                  |
| `npm run lint`                                            | Biome check (no writes). `npm run format` fixes formatting      |
| `npm run build`                                           | `tsc` to `dist/`                                                |
| `npm run usage [-- --days N]`                             | Tokens this app used today and in the last 28 days, per model   |
| `npm run ingest` / `npm run ask "question"` / `npm start` | Run the app (needs a Gemini key, or Ollama with `LLM_PROVIDER=ollama`)|

Node 26. TypeScript runs directly with Node's built-in type stripping, so:

- import with the `.ts` extension (`import { x } from "./x.ts"`),
- use `import type` for types,
- no `enum`, `namespace` or constructor parameter properties (`erasableSyntaxOnly`).

## Map

| File                | Job                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------- |
| `src/config.ts`     | Constants (chunk size, top 3) and `loadSettings()` from environment variables (`LLM_PROVIDER` picks the answer provider, `EMBED_PROVIDER` the one that makes vectors; they are normally the same) |
| `src/chunk.ts`      | `chunkText`: 500-character windows, 100 overlap, CRLF normalized                      |
| `src/similarity.ts` | `cosineSimilarity` (reference/tests) and `distanceToScore`                            |
| `src/llm.ts`        | The only module the app calls for embeddings and answers (`embed`, `generate`); names no provider, picks the embed provider and the answer provider separately from settings, adds the trace spans (both providers recorded) |
| `src/providers/`    | One small file per LLM (large language model) provider: `gemini.ts`, `openai.ts`, `anthropic.ts` (answers only: Claude has no embeddings), `ollama.ts` (each holds its models, its HTTP calls and its provider-specific error advice); `types.ts` is the shared interface; `index.ts` is the one map where providers are chosen |
| `src/errors.ts`     | `AppError`: a message safe to show the user, with an HTTP status |
| `src/store.ts`      | The only code that talks to LanceDB: `writeChunks`, `searchChunks`                    |
| `src/types.ts`      | Shared types: `Chunk`, `ScoredChunk`, `SourceRef`, `Answer`                             |
| `src/open-browser.ts` | `openBrowser`: opens a URL or file in the default browser (used by `start.ts` and `browser/run.ts`) |
| `src/prompt.ts`     | `buildPrompt`, `toSourceRefs`, `formatSources`, the refusal sentence                  |
| `src/answer.ts`     | `answerQuestion`: the one function behind both the web server and `npm run ask`       |
| `src/ingest.ts`     | Read `bakery-docs/`, chunk, embed, store                                              |
| `src/server.ts`     | Node `http` server: `GET /`, `POST /api/ask` with input validation                    |
| `src/start.ts`      | What `npm start` runs: ingest if needed, listen, open browser                         |
| `src/ask.ts`        | Command-line wrapper around `answerQuestion`                                          |
| `src/usage.ts`, `src/show-usage.ts` | `usage.ts`: `recordUsage` (called only from `llm.ts`; appends a line to `data/usage.jsonl`, never throws) and the log reader and daily sums; `show-usage.ts` is `npm run usage`. Counts only this app's calls on this computer; factory token counts are separate (`docs/factory-guide.md`) |
| `src/telemetry.ts`  | OpenTelemetry: `startTelemetry` (from settings), `initTelemetry`, `withSpan`, `setContent`; also sends spans to Langfuse US when both `LANGFUSE_*` keys are set (plain OTLP, no Langfuse package: `docs/design/monitoring.md`) |
| `factory/`          | Only the Open Factory Spec files, no TypeScript: `factory.yaml` (the blueprint), `stages/` (one prompt per stage: triage, write-tests, implement, handoff) and `workers/` (foreman, implementer, test-writer). Keys that start with `x-` are our additions to the spec. Design: `docs/design/open-factory.md`, `docs/design/factory.md` |
| `public/index.html` | The chat page (plain HTML and JavaScript)                                             |
| `bakery-docs/`      | The fictional bakery's documents: the only knowledge the app has                      |
| `browser/`          | Playwright browser test (`app.spec.ts`); the normal CI (`ci.yml`, Ubuntu only) no longer runs it or posts screenshots (off since 2026-12-15 for speed). The full checks (Ubuntu, Windows and macOS plus browser screenshots) are `.github/workflows/ci-full.yml`, started by hand: Actions tab, CI (full), Run workflow, or `gh workflow run ci-full.yml --ref <branch>`; needs `GEMINI_API_KEY` |
| `browser/run.ts`, `browser/paths.ts` | What `npm test` runs after the unit tests: `run.ts` runs Playwright and builds the screenshot gallery; `paths.ts` picks the screenshot folder (`SCREENSHOT_DIR` or `screenshots/<branch>-<commit>/<os>`) |
| `playwright.config.ts` | Playwright settings: Chromium only, tests in `browser/`                           |
| `.env.example`      | Every setting with its default; copy to `.env` (never commit `.env`)                  |
| `test/`             | Vitest tests; `test/helpers/fakeOllama.ts` and `fakeGemini.ts` are fake HTTP servers  |
| `docs/design/`      | Approved designs for the app, the factory and monitoring. Start at `docs/design/README.md` (overview, layout, data shapes, roadmap); factory spec and decisions: `docs/design/factory.md` |
| `factory-runtime/`  | All the factory's TypeScript. `run.ts` is the short main path (check the spec files, read the ticket, make a worktree, run the stages in order, write the report); `stage.ts` runs one stage and its checks; `worktree.ts` does the git work; `harness.ts` and `agent.ts` talk to Ollama (the only model provider) with temperature 0, so the same issue gives the same result; `report.ts` builds the issue comment and the status label from facts; `gates.ts` (= `npm run verify`), `guard.ts`, `checks.ts`, `events.ts`, `ticket.ts` (a plain-language ticket; only the trusted-author check rejects), `trigger.ts`, `usage.ts`, `agent-log.ts`. `spec.ts` checks the tree against the spec's schemas (`spec-schemas/0.2.0/`, copied unchanged; never edit); `support.ts` refuses unsupported spec features. `extensions/` holds what we added beyond the spec, one file each: `token-budget`, `files-changed`, `acceptance-test`, `protected-paths`, `compile-gate`, `verify-gate`, `edit-cycle-guard`, `read-before-edit`, `installed-packages`, `syntax-gate`, `auto-format`, `repeated-call-nudge`, `code-facts`, `acceptance-matches-spec`. Routing: triage (also the spec stage: code gathers facts, the model writes the spec or asks plain questions) says ready or needs info; ready goes write-tests, implement, handoff (handoff runs only after success). Tests use a fake Ollama only (`test/factory-runtime.test.ts`) |
| `.github/workflows/factory.yml` | A trusted person opening a plain GitHub issue, adding the `factory` label, or commenting `/factory` runs `factory-runtime/run.ts` on the owner's own computer through a self-hosted runner (`runs-on: self-hosted`, local Ollama, no API key; only the build job, `ci.yml` never uses it), then pushes `factory/issue-N`, opens a draft pull request ("Closes #N") only when the run finished, comments on the issue, sets exactly one status label (`factory: done`, `factory: needs info` only when triage says the ticket is not ready, `factory: failed` for failed checks, a crash or a refusal; setting one removes the others), uploads the event log, and starts `ci.yml` on the branch (`workflow_dispatch`) because pull requests opened with `GITHUB_TOKEN` trigger no workflows. There is no automatic retry: comment `/factory` or add the label to run again. There is no issue form; never run this workflow from tests |
| `docs/backlog.md` | Every planned future feature in a suggested order, with size, files, dependencies and factory fit; the owner picks tickets from it |
| `docs/factory-guide.md` | Student guide to using the factory: setup, writing a ticket, running, reading the result, troubleshooting |

## Rules

- The fast Vitest suite (`npm run test:unit`) must pass **offline** and stay fast, free and deterministic (it must work for forks without a key): use `test/helpers/fakeGemini.ts`, or `fakeOllama.ts`, never a real service. The browser test and real smoke checks use real Gemini when `GEMINI_API_KEY` is available and fall back to the fake when it is not. Never print, log, screenshot or commit the key.
- The `screenshots` branch only hosts pull request pictures; never merge it into `main`.
- Keep `answerQuestion` the single path for answering; the server and the command line must not diverge.
- Each provider uses its company's standard key name (`GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`); the RAG app reads these settings (the factory uses only local Ollama and needs no key). Any new key must also be added to the hidden-key test in `test/factory-gates.test.ts`.
- Settings come only from environment variables (`.env.example` lists them). Never commit `.env` or any secret.
- Spans never contain vectors, keys, headers or environment variables. Question, prompt and answer text may be recorded only through `setContent` (gated by `TRACE_CONTENT`).
- Keep dependencies minimal. Adding a runtime dependency needs a stated reason in the pull request.
- Change `bakery-docs/` content only when the ticket asks for it; tests and the README quote it.
- Do not edit existing tests or `test/acceptance/` to make a failing check pass; fix the code.
- `factory/` is protected: the factory itself must never edit it, and tests for it use only the fake Ollama server and throwaway git repositories. Never run `npm run open-factory` in tests or CI (the factory workflow runs it, on the owner's computer).
- Keep pull requests small and describe what was verified.
