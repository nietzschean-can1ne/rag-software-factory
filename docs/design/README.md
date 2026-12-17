# Design overview

The entry point to `docs/design/`. It is written for students: each abbreviation is spelled out where it first appears, and a glossary closes the file. Where the code and these documents disagree, the code is right and the document needs fixing.

## What is here

The repository holds two things:

1. **The Moonbeam Bakery Assistant**, a small retrieval-augmented generation (RAG) web app: a customer asks a question, the app finds the best passages in `bakery-docs/` and a model answers from only those, with its sources. Design: [`rag-app.md`](rag-app.md).
2. **The software factory**, a program that turns a plain-language GitHub issue into a tested change and a draft pull request, using a local model (Ollama, `qwen2.5-coder:14b`). Design: [`factory.md`](factory.md) (how it works, checks, extensions, workflows, what it can do today) and [`open-factory.md`](open-factory.md) (the Open Factory Spec and our decisions).

| Document | Read it for |
| --- | --- |
| [`rag-app.md`](rag-app.md) | App flow, files, decisions, tests |
| [`monitoring.md`](monitoring.md) | Traces (OpenTelemetry, Langfuse), the token log, the factory's event log |
| [`factory.md`](factory.md) | One factory run, stages, workers, checks, extensions, workflows, automatic retry, limits |
| [`open-factory.md`](open-factory.md) | Why the spec, what we support and refuse, decisions OF1 to OF10 |
| [`../factory-guide.md`](../factory-guide.md) | Using the factory: setup, writing a ticket, reading a result, troubleshooting |
| [`../backlog.md`](../backlog.md) | What is still open |
| `../../README.md`, `../../AGENTS.md` | The concepts for students; the quick map for coding agents |

## Layout

<<<<<<< HEAD
Current values only. The reasoning and the alternatives we rejected are in the linked documents (the milestone 1 decisions, now history, are numbered D1–D23 in `factory.md`; the current decisions OF1 and later are in `open-factory.md`).

| Area | Decision | Why |
| --- | --- | --- |
| Product | A bakery question-answering web app plus a software factory that grows it | A small, complete, readable system that teaches RAG and automated software building |
| Starting the app | `npm start` starts the server on port **2253** and opens the browser | One command for students. 2253 spells B-A-K-E on a phone keypad. The server listens only on `127.0.0.1` (this computer) so nothing on the network can reach it |
| Language and runtime | **Node 26** (version file `.nvmrc`) running TypeScript directly with its built-in type stripping; `tsc` (the TypeScript compiler) checks types and builds `dist/` | No build step needed to run in development; fewer tools. Imports end in `.ts` and only "erasable" syntax is allowed |
| App models | **Gemini** by default (`LLM_PROVIDER=gemini`): `gemini-embedding-001` turns text into 768 numbers and `gemini-3.5-flash-lite` writes answers, temperature **0** | One free Google AI Studio key and no model download. Cost: text goes to Google, the internet is needed, and free-tier limits apply. Temperature 0 makes answers as repeatable as possible |
| Optional offline models | **Ollama** (`LLM_PROVIDER=ollama`) with `nomic-embed-text` (768 numbers) and `llama3.2` | Free, offline, private, no sign-up, but a model download and a computer that can run it |
| Vector storage | **LanceDB**, a database that stores vectors in a local folder (`data/lancedb`), with exact (flat) search by cosine similarity | No server to install; the data is tiny, so exact search is fast enough and has no approximation errors |
| Chunking and retrieval | 500-character pieces, 100 characters of overlap, top **3** pieces | Small enough to embed well and to quote back; overlap stops a fact being cut in half |
| Settings and secrets | Settings come only from environment variables, usually the gitignored `.env` file (`.env.example` lists them). On GitHub, real secrets live in Actions secrets. **gitleaks** scans every pull request | The same code runs anywhere with different settings; a key pushed to a public repository must be treated as stolen |
| Testing | **Vitest** with **fake Gemini, OpenAI, Claude and Ollama** servers and a fake model server: the fast suite stays offline. **Playwright** (Chromium only) runs one browser test with real Gemini when `GEMINI_API_KEY` is available, otherwise the fake | The fast suite is fast, free, deterministic and works for forks. The browser test proves the whole app, with the real model; CI can run it on Linux, Windows and macOS and show its screenshots on each pull request, but that is turned off since 2026-12-15 to speed up checks (decision 2026-12-14: the owner dropped the rule that nothing may call real Gemini) |
| Code checks | One shared list of gates: typecheck, lint (Biome), test (`npm run test:unit`), build. `npm run verify` and the factory both use `factory-runtime/gates.ts` | Humans, the factory and CI can never disagree about "passing" |
| Where the factory runs | Milestone 1: on the **student's own machine**, `npm run factory -- <issue#>` (`--watch` planned). Open Factory: `npm run open-factory -- <issue#> --unsandboxed` on the same machine today; the `factory` label on an issue runs it in GitHub Actions (phase 3, `.github/workflows/factory.yml`; first run pending) | Each student owns their factory, key and GitHub login; no cloud setup. The rebuild adds isolation, because model-written code should not run on a student's computer |
| Coding agent | Milestone 1: our own small built-in agent calling **Gemini** with a free key from Google AI Studio. Open Factory: a worker chooses a harness (agent program): `gemini` (default), `claude-code` or `codex` | Milestone 1 is free, transparent, cannot run commands or touch protected files. Writing multi-file code needs a bigger model than a laptop runs. The harnesses are interchangeable per worker |
| Who may file tickets | Only the repository owner, members and collaborators | A run executes model-written code on the owner's computer, and the repository may be public |
| Definition of done | Tickets contain no code: the factory's write-tests stage writes an acceptance test that must fail today, it is locked, and implement must make it pass without changing it. Strict rules keep the test honest (`open-factory.md`, OF6 to OF8) | The owner writes plain-language issues; the test is the judge |
| Merging | The owner approves the first few factory pull requests; auto-merge comes later | Trust is earned before the factory merges alone |
| Monitoring | OpenTelemetry spans (a standard way to record what a program does) printed to the console now; **Langfuse** (United States region) as a later ticket; Sentry and Grafana only when the app is hosted | No account needed to start; hosted tools matter only when there is a hosted app |
| Repository | Public | Free unlimited CI minutes, branch rules, secret scanning, and others can copy it as a template |
| Regions | Always the **United States** region for hosted services (for example `https://us.cloud.langfuse.com`) | One consistent choice; avoids mixing data between regions |

## 3. Repository layout

```text
.
├── .env.example               every setting with its default; copy to .env (which git ignores)
├── .gitattributes             line-ending rules so Windows, macOS and Linux agree
├── .gitignore                 keeps .env, node_modules, dist, data/, screenshots/ and .factory/ out of git
├── .nvmrc                     the Node version (26)
├── AGENTS.md                  the quick map and rules for coding agents
├── LICENSE                    the project's license
├── README.md                  the student guide that explains every idea from zero
├── biome.json                 formatter and linter settings (Biome)
├── package.json               scripts (start, ingest, ask, factory, open-factory, verify, test ...) and dependencies
├── playwright.config.ts       Playwright settings: Chromium only, tests in browser/
├── tsconfig.json              TypeScript settings for type checking (src, test, factory, factory-runtime, browser and the two config files)
├── tsconfig.build.json        TypeScript settings for building src/ into dist/
├── vitest.config.ts           test runner settings (test/**/*.test.ts, 30 s timeouts)
│
├── .github/
│   └── workflows/
│       ├── ci.yml                 checks on Ubuntu only (Windows, macOS and browser screenshots are off for now; `ci-full.yml` runs them by hand), plus a gitleaks scan
│       └── factory.yml            a new issue, the `factory` label or a `/factory` comment runs the factory on the owner's self-hosted runner and opens a draft pull request
│
├── bakery-docs/               the only knowledge the app has (a fictional bakery)
│   ├── history.md                 the bakery's story
│   ├── location-and-contact.md    address and contact details
│   ├── menu.md                    items and prices
│   ├── opening-hours.md           opening hours (its own file so retrieval finds it)
│   └── staff-policies.txt         customer and staff policies: refunds, pre-orders (a .txt file, to show both formats work)
│
├── browser/                   the Playwright browser test and its runner
│   ├── app.spec.ts                the browser test (real Gemini with a key, else fake); screenshots go to screenshots/ (gitignored)
│   ├── paths.ts                   names the screenshot folder: screenshots/<branch>-<commit>/<os>
│   └── run.ts                     what npm test runs after the fast suite: the browser test, then a gallery page
│
├── docs/
│   ├── backlog.md                 every planned future feature, in a suggested order
│   ├── factory-guide.md           student guide to using the factory: setup, tickets, running, troubleshooting
│   └── design/                    the approved designs
│       ├── README.md                  this overview
│       ├── factory.md                 history: the deleted milestone 1 factory and its decisions
│       ├── monitoring.md              tracing and monitoring plan
│       ├── open-factory.md            the rebuild of the factory on the Open Factory Spec
│       └── rag-app.md                 the bakery assistant design
│
├── factory/                   the software factory's Open Factory Spec files (no code)
│   ├── factory.yaml               the blueprint (stages and edges) and worker defaults; `x-` keys are our additions
│   ├── stages/                    triage.md, write-tests.md, implement.md, handoff.md
│   └── workers/                   foreman, test-writer and implementer (each has a worker.md)
│
├── factory-runtime/           all the factory's TypeScript: runs the files in factory/
│   ├── run.ts                     the short main path: `npm run open-factory -- <issue#> --unsandboxed`
│   ├── stage.ts                   runs one stage and its checks
│   ├── worktree.ts                the git work (worktree, branch, commits)
│   ├── harness.ts                 starts the agent for one stage with its time limit
│   ├── agent.ts                   the agent loop that talks to Ollama (temperature 0)
│   ├── report.ts                  the issue comment (built from facts), the status label, the pull request text
│   ├── checks.ts, gates.ts, guard.ts   the checks; `npm run verify` runs gates.ts
│   ├── events.ts, agent-log.ts, usage.ts   events.jsonl, the agent log, token counts
│   ├── ticket.ts, trigger.ts      plain-language tickets; which GitHub events start a run
│   ├── spec.ts, support.ts        the spec check against the schemas; the supported subset
│   ├── spec-schemas/0.2.0/        the spec's own JSON Schema files, copied unchanged (never edit)
│   └── extensions/                what we added beyond the spec, one file each: token-budget, files-changed, acceptance-test, protected-paths, compile-gate, verify-gate, edit-cycle-guard, read-before-edit, installed-packages, syntax-gate, auto-format, repeated-call-nudge
│
├── public/
│   └── index.html             the chat page (plain HTML and JavaScript)
│
├── src/                       the bakery assistant
│   ├── answer.ts                  answerQuestion: the one path behind the web page and the command line
│   ├── ask.ts                     command-line wrapper: npm run ask "question"
│   ├── chunk.ts                   cuts a document into overlapping 500-character pieces
│   ├── config.ts                  constants and loadSettings() from environment variables
│   ├── ingest.ts                  reads bakery-docs/, chunks, embeds, stores
│   ├── errors.ts                  AppError: a message safe to show the user, with an HTTP status
│   ├── llm.ts                     the only module the app calls for embeddings and answers; names no provider, picks one from settings, adds the trace spans
│   ├── providers/                 one small file per LLM (large language model) provider
│   │   ├── anthropic.ts           Claude: answers only (no embeddings), HTTP calls, key and credit advice
│   │   ├── gemini.ts              Gemini: models, HTTP calls, key advice
│   │   ├── index.ts               the one map where providers are chosen (add one line per provider)
│   │   ├── ollama.ts              Ollama: models, HTTP calls, `ollama pull` advice
│   │   ├── openai.ts              OpenAI: models, 768-number embeddings, HTTP calls, key and credit advice
│   │   └── types.ts               the interface every provider implements
│   ├── open-browser.ts            opens a URL or file in the default browser (used by start.ts and browser/run.ts)
│   ├── prompt.ts                  builds the prompt, source references, and the refusal sentence
│   ├── server.ts                  the web server: GET / and POST /api/ask, with input checks
│   ├── similarity.ts              cosine similarity and the distance-to-score conversion
│   ├── start.ts                   what npm start runs: ingest if needed, listen, open the browser
│   ├── store.ts                   the only code that talks to LanceDB (writeChunks, searchChunks)
│   ├── telemetry.ts               OpenTelemetry setup: initTelemetry, withSpan, setContent
│   └── types.ts                   the shared data shapes (Chunk, ScoredChunk, SourceRef, Answer)
│
└── test/                      the fast Vitest suite, all offline
    ├── chunk.test.ts              chunking
    ├── e2e.test.ts                the whole ingest and ask flow against a fake server
    ├── factory-gates.test.ts      gate runner, scrubbed environment, events file
    ├── factory-guard.test.ts      the protected-path rules
    ├── factory-report.test.ts     the issue comment and the status labels
    ├── factory-trigger.test.ts    which GitHub events start a run
    ├── factory-workflow.test.ts   the workflow files and the stage prompts
    ├── factory-runtime.test.ts    the factory runtime with a fake Ollama (and the plain-language ticket rules)
    ├── factory-spec.test.ts       the factory/ tree against the spec's schemas
    ├── gemini.test.ts             the Gemini provider against a fake Gemini server
    ├── prompt.test.ts             prompt building and sources
    ├── similarity.test.ts         cosine similarity
    ├── store.test.ts              LanceDB storage and search
    ├── telemetry.test.ts          spans and attributes
    └── helpers/
        ├── fakeGemini.ts              a pretend Gemini server (the default provider)
        ├── fakeModel.ts               a pretend chat model server for factory tests
        ├── fakeOllama.ts              a pretend Ollama server
        ├── run.ts                     helper that starts the real app as a child process in tests, with a clean environment
        ├── tempRepo.ts                makes throwaway git repositories
        └── ticketBody.ts              a valid example ticket body
=======
```
bakery-docs/        the documents the app knows (the only knowledge it has)
src/                the app (TypeScript, run directly by Node)
public/index.html   the chat page
test/               Vitest tests; test/helpers has fake model servers; test/acceptance is written by the factory
browser/            Playwright browser test and screenshot gallery
factory/            Open Factory Spec files only: factory.yaml, stages/, workers/
factory-runtime/    the TypeScript that runs factory/: run.ts, stage.ts, agent.ts, checks.ts ...; extensions/; spec-schemas/
.github/workflows/  ci.yml, ci-full.yml, factory.yml, factory-retry.yml
docs/               these documents, the guide and the backlog
>>>>>>> 73f30aa (Rewrite docs to match the code)
```

## Data shapes

**Chunk** (`src/types.ts`): `{ id: "menu.md#2", source: "menu.md", index: 2, text }`. A **scored chunk** adds `score` (cosine similarity). A **source reference** is `{ id, source, score }`.

**The stored row** (LanceDB table `chunks`, `src/store.ts`): the chunk fields plus `vector`, 768 numbers. The table also remembers which provider and model made the vectors; the app refuses to search it after the embedding model changes until `npm run ingest` is run again.

**`POST /api/ask`** (`src/server.ts`): body `{ "question": "..." }` (JSON, at most 500 characters). Answer `{ "answer": "...", "sources": [{ "id", "source", "score", "url" }] }`, where `url` is `/api/passage?id=<id>`. `sources` is empty when the answer is the refusal sentence. Errors are `{ "error": "..." }` with status 400, 403, 405, 413, 415 or 500, the message safe to show.

**Settings** are environment variables only, read by `loadSettings` in `src/config.ts`; `.env.example` lists every one with its default:

| Setting | Meaning |
| --- | --- |
| `LLM_PROVIDER` | `gemini` (default), `openai`, `anthropic` or `ollama`: who writes answers |
| `EMBED_PROVIDER` | Who makes vectors; defaults to `LLM_PROVIDER`; required with `anthropic` |
| `GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` | Keys, each sent only to its own company |
| `LLM_MODEL`, `LLM_EMBED_MODEL` | Override the default models |
| `GEMINI_BASE_URL`, `OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL`, `OLLAMA_HOST` | Server addresses; tests point them at fake servers |
| `PORT` (2253), `NO_OPEN`, `DOCS_DIR`, `DB_PATH` | Server and storage |
| `OTEL_TRACES_EXPORTER`, `OTEL_SERVICE_NAME`, `TRACE_CONTENT`, `LANGFUSE_*`, `OTEL_EXPORTER_OTLP_*` | Tracing; see [`monitoring.md`](monitoring.md) |

The factory has no settings of its own except `OLLAMA_HOST`; its model is in `factory/factory.yaml`.

**The factory's files** per run, in `.factory/runs/issue-N/`: `events.jsonl` (one JSON line per event: stage started and finished, check passed or failed, and so on), agent logs, `comment.md` (the issue comment), `pull-request.md` (only when the run finished) and `result.json` (the status label). The worktree is `.factory/worktrees/issue-N` on the branch `factory/issue-N`. All are ignored by git.

## Glossary

- **RAG (retrieval-augmented generation):** find relevant passages first, then have a model answer from them.
- **Embedding:** a list of numbers that stands for the meaning of a text; similar texts get similar lists.
- **Chunk:** a 500-character piece of a document (100 characters overlap the next).
- **Cosine similarity:** how close two embeddings are, from -1 to 1.
- **LanceDB:** the small database file that stores the chunks and their vectors.
- **Provider:** a company or program that supplies a model (Gemini, OpenAI, Anthropic, Ollama).
- **Ollama:** a program that runs models on your own computer.
- **OTel (OpenTelemetry), trace, span:** an open standard for recording what a program did; a trace is one request, a span is one step of it.
- **Factory, stage, worker, check:** see [`factory.md`](factory.md).
- **OFS (Open Factory Spec):** the file format that describes the factory; see [`open-factory.md`](open-factory.md).
- **Token:** a small piece of text, about three quarters of a word, that a model reads or writes.
