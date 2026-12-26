# AGENTS.md: guide for coding agents

Moonbeam Bakery Assistant is a small TypeScript retrieval-augmented generation (RAG) web app. A customer asks a question; the app finds the most relevant passages in `bakery-docs/` and has a model (Gemini by default, asked once on first launch; Claude, Ollama, OpenAI, Grok or Anthropic application programming interface (API) optional) answer from them, showing its sources. A software factory (`factory/`, `factory-runtime/`) turns plain-language GitHub issues into draft pull requests. [`README.md`](README.md) explains the concepts; this file is the quick map.

## Commands

| Command | What it does |
| --- | --- |
| `npm run verify` | **Run before you finish.** typecheck, lint, unit tests, build (same gates the factory uses) |
| `npm run test:unit` | Vitest. Fast, offline, uses the pretend servers in `test/helpers/` |
| `npm test` | Unit tests, then the Playwright browser test and a screenshot gallery (needs `npx playwright install chromium`) |
| `npm run typecheck` / `npm run lint` / `npm run build` | `tsc --noEmit` / `biome ci .` / `tsc` to `dist/` |
| `npm run format` | Fix formatting (Biome) |
| `npm run ingest` / `npm run ask "question"` / `npm start` | Run the app (asks which model to use on first launch; default Gemini uses `GEMINI_API_KEY` for both embeddings and answers, or pick `claude`, `ollama` for offline, `openai`, `grok` or `anthropic`) |
| `npm run usage [-- --days N]` | Tokens this app used, per model |
| `npm run open-factory -- <issue#> --unsandboxed` | Run the factory by hand; humans only, uses `FACTORY_AGENT` (default `claude` via Claude Code, or `ollama` / `gemini` / `openai` / `grok`; asks once on first launch). Never run it in tests or continuous integration (CI) |

Node 26 runs TypeScript directly (type stripping): import with the `.ts` extension, use `import type` for types, and no `enum`, `namespace` or constructor parameter properties.

Pull request checks (`ci.yml`) run on Ubuntu, Windows and macOS, with Playwright browser screenshots posted on same-repository pull requests and a `gitleaks` secret scan. `ci-full.yml` runs the same cross-platform checks and browser screenshots by hand with `GEMINI_API_KEY`.

## Layout

| Path | Job |
| --- | --- |
| `src/config.ts` | Constants and `loadSettings()` from environment variables |
| `src/llm.ts` | The only module the app calls for `embed` and `generate`; names no provider; adds trace spans and usage records |
| `src/providers/` | One file per provider (`claude`, `gemini`, `openai`, `grok`, `anthropic`, `ollama`); `types.ts` is the interface, `index.ts` the one map that picks them |
| `src/store.ts` | The only code that talks to LanceDB (`writeChunks`, `searchChunks`, `getChunk`, index-info check) |
| `src/answer.ts` | `answerQuestion`, the single path for answering (server and command line both use it) |
| `src/prompt.ts`, `src/chunk.ts`, `src/similarity.ts`, `src/ingest.ts` | Prompt and refusal sentence; chunking (500 characters, 100 overlap); scores; reading `bakery-docs/` |
| `src/server.ts`, `src/start.ts`, `src/first-launch.ts`, `src/open-browser.ts`, `src/ask.ts` | `GET /`, `GET /api/health`, `POST /api/ask`, `GET /api/passage`; `npm start` (first-launch model prompt, browser launch); command line |
| `src/telemetry.ts`, `src/usage.ts`, `src/show-usage.ts`, `src/errors.ts`, `src/types.ts` | OpenTelemetry spans (and Langfuse or OpenTelemetry Protocol (OTLP) export); token usage log and `npm run usage`; `AppError` (message safe to show); shared types |
| `public/index.html` | The chat page (plain HyperText Markup Language (HTML) and JavaScript) |
| `bakery-docs/` | The fictional bakery's documents: the only knowledge the app has |
| `test/`, `browser/` | Vitest tests (pretend servers in `test/helpers/`; locked factory tests in `test/acceptance/`); Playwright test |
| `factory/` | Open Factory Spec files only: `factory.yaml`, `stages/`, `workers/` |
| `factory-runtime/` | All the factory's TypeScript: `run.ts` is the main path (triage also writes a spec from facts gathered by `extensions/code-facts.ts`), `claude-code-agent.ts` runs Claude Code, `providers.ts` lists the agent-loop providers (Ollama, Gemini, OpenAI, Grok), `extensions/` holds our additions to the spec (one file each), `spec-schemas/` is copied unchanged |
| `.github/workflows/` | `ci.yml`, `ci-full.yml`, `factory.yml` (runs on the owner's self-hosted runner), `factory-retry.yml` |
| `docs/` | `docs/design/README.md` is the entry point to the designs; `docs/factory-guide.md`; `docs/backlog.md` |

## Protected paths

- `factory/` must never be edited by the factory. Its tests use only the pretend servers and commands (`fakeOllama.ts`, `fakeClaude.ts`, `fakeChatEndpoint.ts`) and throwaway Git repositories.
- A factory run may change only `src/**`, `public/**` and new files under `test/` (rules in `factory-runtime/guard.ts`). It may never edit `test/acceptance/`, existing tests, workflows, `docs/`, `bakery-docs/` or `factory-runtime/`.
- `factory-runtime/spec-schemas/` is copied from the spec; never edit it.
- The `screenshots` branch only hosts pull request pictures; never merge it into `main`.

## Rules

- `npm run test:unit` must pass **offline** and stay fast, free and deterministic (it must work for forks without a key): use the pretend servers and commands in `test/helpers/` (`fakeGemini.ts`, `fakeOpenAi.ts`, `fakeAnthropic.ts`, `fakeOllama.ts`, `fakeClaude.ts`, `fakeClaudeApp.ts`, `fakeChatEndpoint.ts`). Never print, log, screenshot or commit a key.
- Keep `answerQuestion` the single path for answering.
- Each provider uses its company's standard key name (`GEMINI_API_KEY`, `OPENAI_API_KEY`, `XAI_API_KEY`, `ANTHROPIC_API_KEY`); `claude` uses a Claude subscription with no key (and strips `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN`). Any new key must also be added to the hidden-key test in `test/factory-gates.test.ts`.
- Settings come only from environment variables (`.env.example` lists them). Never commit `.env` or any secret.
- Spans never contain vectors, keys, headers or environment variables. Question, prompt and answer text may be recorded only through `setContent` (gated by `TRACE_CONTENT`).
- Keep dependencies minimal; a new runtime dependency needs a stated reason in the pull request.
- Change `bakery-docs/` only when the ticket asks; tests and the README quote it.
- Do not edit existing tests or `test/acceptance/` to make a failing check pass; fix the code.
- Write for students: spell out every abbreviation in parentheses the first time it appears in a file.
- Keep pull requests small and say what you verified.
