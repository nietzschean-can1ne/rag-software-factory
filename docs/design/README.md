# Design overview

This is the entry point to `docs/design/`. It is written for students. Every abbreviation is spelled out the first time it appears, and a glossary is at the end. The facts here come from the code and documents on this branch; if the code and this file ever disagree, the code is right and this file has a bug.

> **Which factory is current.** The software factory is being rebuilt on the **Open Factory Spec** (a published, file-based format for software factories; design in [`open-factory.md`](open-factory.md)). Phases 1 and 2 are built: the definition files in `factory/` and a runtime core in `factory-runtime/` that runs them (`npm run open-factory -- <issue#> --unsandboxed`, for humans only; it has never been run for real). The milestone 1 factory (`npm run factory`, described in [`factory.md`](factory.md)) still works beside it. Where this overview says "milestone 1", it describes that older factory.

## 1. What we are building

**The Moonbeam Bakery Assistant** is a small web app. A customer types a question about a fictional bakery ("How much is a Comet Croissant?"). The app finds the three most relevant passages in the bakery's own documents and asks a language model to answer from those passages only. By default the model is Gemini (Google's hosted model, reached with a free key); Ollama (a program that runs models on your own computer) is the optional offline choice. It shows the answer and the sources it used. This pattern is called **RAG** (retrieval-augmented generation: first retrieve relevant text, then generate an answer from it). Details: [`rag-app.md`](rag-app.md).

**The software factory** is a program that turns a written request into a tested code change. A student or the owner writes a **ticket** (a GitHub issue filled in with a fixed form). In milestone 1 the form includes a ready-made acceptance test; in the Open Factory design tickets are plain language and the factory writes the test. The factory reads the ticket, asks a strong cloud model (Gemini) for edits, applies them under strict rules, and runs the same automatic checks a human's change would face. Milestone 1 runs on each student's own computer; the Open Factory design moves runs into GitHub Actions sandboxes (planned, phase 3). Details: [`factory.md`](factory.md) (milestone 1) and [`open-factory.md`](open-factory.md) (the rebuild).

**Monitoring** is how we watch both programs while they run: tracing spans printed to the terminal today, dashboards later. Details: [`monitoring.md`](monitoring.md).

| Document | What it covers |
| --- | --- |
| [`rag-app.md`](rag-app.md) | The bakery assistant: data, retrieval, prompts, tests |
| [`factory.md`](factory.md) | The milestone 1 software factory: flow, files, 23 decisions with reasons and tradeoffs, roadmap (partly superseded by `open-factory.md`) |
| [`open-factory.md`](open-factory.md) | The rebuild of the factory on the Open Factory Spec: decisions, supported subset, phases |
| [`../factory-guide.md`](../factory-guide.md) | Student guide to using the factory: setup, tickets, running, troubleshooting |
| [`monitoring.md`](monitoring.md) | Tracing and monitoring plan, including the factory's spans |
| [`../backlog.md`](../backlog.md) | Every planned future feature, in a suggested order, with size, files and dependencies |

## 2. Decisions so far

Current values only. The reasoning and the alternatives we rejected are in the linked documents (the milestone 1 factory decisions are numbered D1–D23 in `factory.md`, the Open Factory decisions OF1 and later in `open-factory.md`).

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
| Code checks | One shared list of gates: typecheck, lint (Biome), test (`npm run test:unit`), build. `npm run verify` and the milestone 1 factory both use `factory/gates.ts` | Humans, the factory and CI can never disagree about "passing" |
| Where the factory runs | Milestone 1: on the **student's own machine**, `npm run factory -- <issue#>` (`--watch` planned). Open Factory: `npm run open-factory -- <issue#> --unsandboxed` on the same machine today; the `factory` label on an issue runs it in GitHub Actions (phase 3, `.github/workflows/factory.yml`; first run pending) | Each student owns their factory, key and GitHub login; no cloud setup. The rebuild adds isolation, because model-written code should not run on a student's computer |
| Coding agent | Milestone 1: our own small built-in agent calling **Gemini** with a free key from Google AI Studio. Open Factory: a worker chooses a harness (agent program): `gemini` (default), `claude-code` or `codex` | Milestone 1 is free, transparent, cannot run commands or touch protected files. Writing multi-file code needs a bigger model than a laptop runs. The harnesses are interchangeable per worker |
| Who may file tickets | Only the repository owner, members and collaborators | In milestone 1 the acceptance test in a ticket runs as code on the student's computer, and the repository is public |
| Definition of done | Milestone 1: the **owner writes the locked acceptance test** for each ticket; the factory may not edit it. Open Factory (decided 2026-12-14): tickets contain no code, the factory writes the test from the acceptance criteria, and strict rules keep it honest (`open-factory.md`, OF2 and OF6) | A human defines "done" in words; locking the test commit stops a model cheating by editing tests |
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
│       ├── ci.yml                 checks on Linux only (Windows, macOS and browser screenshots turned off 2026-12-15 for speed), plus a gitleaks scan
│       └── factory.yml            the `factory` label on an issue runs the Open Factory runtime and opens a draft pull request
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
│       ├── factory.md                 the milestone 1 factory specification and its decisions
│       ├── monitoring.md              tracing and monitoring plan
│       ├── open-factory.md            the rebuild of the factory on the Open Factory Spec
│       └── rag-app.md                 the bakery assistant design
│
├── factory/                   the software factory: milestone 1 TypeScript plus the Open Factory definition files
│   ├── agent.ts                   milestone 1: the built-in agent: builds the request, parses and applies SEARCH/REPLACE edits
│   ├── context.ts                 milestone 1: picks which repository files the model sees (only files git tracks), within a token budget
│   ├── events.ts                  writes events.jsonl and adds the events to the active span
│   ├── gates.ts                   the gate runner and scrubbed environment; `npm run verify` runs it
│   ├── guard.ts                   the path allowlist and the final-diff check
│   ├── llm.ts                     milestone 1: the only code that talks to the factory model (settings and one chat call)
│   ├── run.ts                     milestone 1: the whole one-shot run, the result summary, the command-line entry
│   ├── ticket.ts                  milestone 1: reads an issue through gh and validates the ticket with Zod
│   ├── factory.yaml               Open Factory: the blueprint (stages and edges) and worker defaults
│   ├── automations/intake/automation.md   Open Factory: the intake automation
│   ├── prompts/
│   │   └── system.md                  milestone 1: the instructions given to the model
│   ├── runners/linux.yaml         Open Factory: the runner definition
│   ├── stages/                    Open Factory: triage.md, write-tests.md, implement.md, handoff.md
│   └── workers/                   Open Factory: foreman, test-writer and implementer (each has a worker.md)
│
├── factory-runtime/           Open Factory runtime core: runs the files in factory/
│   ├── checks.ts                  the x-checks: test written, test real, test fails first, protected paths, locked test unchanged, verify
│   ├── harness.ts                 starts the Claude Code, Codex or Gemini command line for one worker
│   ├── run.ts                     the runtime entry: `npm run open-factory -- <issue#> --unsandboxed`
│   ├── spec.ts                    reads the tree and checks it against the spec's JSON Schemas and cross-file rules
│   ├── support.ts                 the supported subset of the spec; anything else stops the run
│   ├── ticket.ts                  plain-language tickets (no code)
│   └── spec-schemas/0.2.0/        the spec's own JSON Schema files, copied unchanged (never edit)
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
    ├── factory-agent.test.ts      edit parsing and applying, protected paths, the guard
    ├── factory-context.test.ts    which files the model sees (only files git tracks)
    ├── factory-gates.test.ts      gate runner, scrubbed environment, events file
    ├── factory-guide.test.ts      checks the factory guide's claims against the code
    ├── factory-run.test.ts        one end-to-end milestone 1 run (fake model, throwaway git repository)
    ├── factory-runtime.test.ts    the Open Factory runtime with a fake harness
    ├── factory-spec.test.ts       the factory/ tree against the spec's schemas
    ├── factory-ticket.test.ts     ticket parsing and the trusted-author rule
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
```

Folders created while running, all ignored by git: `node_modules/` (installed packages), `dist/` (built output), `data/lancedb/` (the vector database), `.factory/` (factory worktrees and run logs), `screenshots/` (browser test pictures) and `test-results/` (Playwright output).

### Which file owns what in the app's data flow

| Step | File | Owns |
| --- | --- | --- |
| Settings | `src/config.ts` | Constants and environment variables |
| Cut documents | `src/chunk.ts` | Chunking |
| Talk to the LLM | `src/llm.ts`, then the chosen file in `src/providers/` | Turning text into vectors and generating answers |
| Store and search | `src/store.ts` | The LanceDB table |
| Score | `src/similarity.ts` | Turning distance into a similarity score |
| Build the prompt | `src/prompt.ts` | Numbered passages, instructions, the refusal sentence, source references |
| Answer | `src/answer.ts` | The whole question flow |
| Load documents | `src/ingest.ts` | Read, chunk, embed, store |
| Serve | `src/server.ts`, `src/start.ts`, `public/index.html` | The web server, startup, the page |
| Command line | `src/ask.ts` | The same answer path without a browser |
| Record | `src/telemetry.ts` | Spans |

## 4. Data

### 4.1 Chunk, scored chunk, source reference and answer (`src/types.ts`)

```ts
export interface Chunk {
  id: string;      // "<file>#<index>"
  source: string;  // file name inside bakery-docs/
  index: number;
  text: string;
}
export interface ScoredChunk extends Chunk { score: number }
export interface SourceRef { id: string; source: string; score: number }
export interface Answer { answer: string; sources: SourceRef[] }
```

| Field | Type | Meaning | Example from the bakery |
| --- | --- | --- | --- |
| `id` | text | The chunk's name: file name, `#`, position | `menu.md#1` |
| `source` | text | The document the chunk came from | `menu.md` |
| `index` | whole number | Position of the chunk in that document, from 0 | `1` |
| `text` | text | The passage itself (about 500 characters) | `- **Sourdough Boule** - $8.00. Baked daily with our 5-year-old starter...` |
| `score` | number | Similarity to the question (higher is closer; computed from cosine distance) | `0.82` |
| `answer` | text | The model's reply, or the refusal sentence | `A Comet Croissant costs $4.50. [1]` |
| `sources` | list of `SourceRef` | The chunks the answer was built from; empty when the model refuses | see 4.3 |

### 4.2 The stored row (the LanceDB table `chunks`)

```ts
export interface StoredChunk extends Chunk {
  vector: number[]; // 768 numbers from the embed provider: gemini-embedding-001, text-embedding-3-small (asked for 768) or nomic-embed-text
}
```

| Field | Type | Meaning | Example from the bakery |
| --- | --- | --- | --- |
| `id`, `source`, `index`, `text` | as above | The chunk | `menu.md#1`, `menu.md`, `1`, `"- **Sourdough Boule** - $8.00..."` |
| `vector` | list of 768 numbers | The meaning of the text as numbers; similar meanings give nearby vectors | `[0.013, -0.071, 0.042, ... 765 more]` |

The table is replaced completely on every ingest. Searches use cosine distance and return `_distance`, which `src/similarity.ts` turns into `score`. With Ollama the stored text is embedded with the prefix `search_document: ` and questions with `search_query: `, as `nomic-embed-text` expects. With Gemini the same split is made with the task types `RETRIEVAL_DOCUMENT` and `RETRIEVAL_QUERY`. The database folder also holds `embedder.json` (provider, model, dimensions); asking with a different provider or model is refused until `npm run ingest` is run again.

### 4.3 The `/api/ask` request and response

Request (`POST /api/ask`, JSON, question at most 500 characters):

```json
{ "question": "How much is a Comet Croissant?" }
```

Response, status 200:

```json
{
  "answer": "A Comet Croissant costs $4.50. It is a buttery croissant laminated with cardamom sugar. [1]",
  "sources": [
    { "id": "menu.md#0", "source": "menu.md", "score": 0.83 }
  ]
}
```

Response when the documents do not say, status 200 (note the empty sources):

```json
{ "answer": "I don't know based on the provided documents.", "sources": [] }
```

Errors always look like `{ "error": "Please type a question." }`. The status is 400 (bad input), 403 (wrong host name), 405 or 415 (wrong method or content type), 413 (request body over 10 KB), 503 (documents not ingested yet or ingested with another embed provider, the provider's key missing or rejected, rate limit (status 429) reached or prepaid credits used up, a provider unreachable, or an Ollama model missing), 502 (another provider error) or 500 (anything unexpected).

### 4.4 Settings and environment variables

| Name | Default | Used by |
| --- | --- | --- |
| `LLM_PROVIDER` | `gemini` (or `openai`, `anthropic`, `ollama`) | `src/config.ts` (the old name `MODEL_PROVIDER` now stops with a message to rename it). Decision 2026-12-14: Gemini is the default (one free key, no download); Ollama is optional and offline |
| `GEMINI_API_KEY` | not set (required when `gemini` answers or embeds) | `src/config.ts`, then `src/providers/gemini.ts`; sent only in the `x-goog-api-key` header |
| `OPENAI_API_KEY` | not set (required when `openai` answers or embeds; prepaid credits) | `src/config.ts`, then `src/providers/openai.ts`; sent only as a bearer `authorization` header |
| `ANTHROPIC_API_KEY` | not set (required when `LLM_PROVIDER=anthropic`; prepaid credits) | `src/config.ts`, then `src/providers/anthropic.ts`; sent only in the `x-api-key` header |
| `EMBED_PROVIDER` | same as `LLM_PROVIDER` | `src/config.ts`, `src/llm.ts`. `gemini`, `openai` or `ollama`. **Required when `LLM_PROVIDER=anthropic`**: Claude has no embedding model, and `loadSettings` stops with a clear message |
| `LLM_MODEL`, `LLM_EMBED_MODEL` | the provider's default | `src/config.ts`, then the provider file; optional overrides of the answer and embedding models |
| `OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL` | each company's address | `src/config.ts`; overridden by tests to point at the fake servers |
| `GEMINI_BASE_URL` | `https://generativelanguage.googleapis.com/v1beta` | `src/config.ts`; overridden by tests to point at the fake Gemini |
| `OLLAMA_HOST` | `http://localhost:11434` | `src/config.ts`, then `src/providers/ollama.ts` (only when the provider is `ollama`) |
| `PORT` | `2253` | `src/start.ts`, `src/server.ts` |
| `NO_OPEN` | not set (browser opens) | `src/config.ts`: any value stops the browser opening. `CI` does the same |
| `DOCS_DIR` | `bakery-docs` | `src/ingest.ts` |
| `DB_PATH` | `data/lancedb` | `src/store.ts` |
| `OTEL_TRACES_EXPORTER` | `none` in code (`console` in `.env.example`) | `src/telemetry.ts`; also `factory/run.ts` |
| `OTEL_SERVICE_NAME` | `moonbeam-bakery-assistant` (factory: `moonbeam-software-factory`) | `src/telemetry.ts` |
| `TRACE_CONTENT` | `false` (`true` in `.env.example`) | `setContent`: records question, prompt and answer text on spans |
| `LANGFUSE_BASE_URL` | `https://us.cloud.langfuse.com` | Reserved for the later Langfuse ticket; unused today |
| (factory) | The milestone 1 factory has no settings of its own (decision 2026-12-15): `factory/llm.ts` reads `LLM_PROVIDER`, `LLM_MODEL` and the provider's standard key through `loadSettings` and calls `src/providers/` | `factory/llm.ts` |

### 4.5 The milestone 1 factory ticket (`factory/ticket.ts`)

The Open Factory's plain-language ticket has no test field (see `factory-runtime/ticket.ts` and `open-factory.md`).

```ts
interface Ticket {
  number: number;
  title: string;
  summary: string;           // required
  usage: string;             // required
  acceptance: string;        // required, needs Given, When and Then lines
  acceptanceTest: string;    // required, needs an it(...) or test(...) block
  files: string[];           // from "Files hint", comma or line separated
  outOfScope: string;
  allowDependencies: boolean; // from the checkbox
}
```

| Field | Type | Meaning | Example |
| --- | --- | --- | --- |
| `number`, `title` | number, text | The GitHub issue | `12`, `Show answer confidence` |
| `summary` | text | What the customer wants | `As a customer I want to see how confident the answer is, so that I know when to double-check.` |
| `usage` | text | An example of using the feature | `npm run ask "How much is a Comet Croissant?"` |
| `acceptance` | text | Given/When/Then criteria | `Given a question / When I ask it / Then the answer shows a confidence` |
| `acceptanceTest` | text (code) | Milestone 1 only (the Open Factory removes this field). Vitest code written by the owner; saved as `test/acceptance/issue-12.test.ts` | `it("shows confidence", ...)` |
| `files` | list of paths | Files the model should see | `["src/answer.ts"]` |
| `outOfScope` | text | What not to do | `Do not change the web page` |
| `allowDependencies` | true/false | Whether a new dependency is allowed | `false` |

The issue also carries `authorAssociation` (`OWNER`, `MEMBER`, `COLLABORATOR`, `CONTRIBUTOR`, `NONE` ...); only the first three are accepted.

### 4.6 The factory edit (SEARCH/REPLACE)

The model answers with blocks like this one (no code fences, nothing else around them):

```text
src/answer.ts
<<<<<<< SEARCH
  return { answer: text, sources };
=======
  return { answer: text, sources, confidence: sources[0]?.score ?? 0 };
>>>>>>> REPLACE
```

It is parsed into:

```ts
interface Edit { path: string; search: string; replace: string }
```

| Field | Type | Meaning | Example |
| --- | --- | --- | --- |
| `path` | text | File to change, relative to the repository | `src/answer.ts` |
| `search` | text | The exact old text; it must appear exactly once. Empty means "create a new file" | `return { answer: text, sources };` |
| `replace` | text | The new text | `return { answer: text, sources, confidence: ... };` |

At most 20 edits per answer. If any edit is refused or does not match, none is written.

### 4.7 An `events.jsonl` line (milestone 1)

`.factory/runs/issue-12/events.jsonl` holds one JSON object per line. Every line has `time` and `type`; the rest depends on the type.

```json
{"time":"2026-12-12T18:44:03.120Z","type":"run.started","issue":12,"model":"gemini-3.5-flash-lite"}
{"time":"2026-12-12T18:44:09.481Z","type":"model.called","promptTokens":5210,"completionTokens":344,"latencyMs":6102,"messages":2}
{"time":"2026-12-12T18:44:41.002Z","type":"gate.failed","gate":"typecheck","exitCode":2,"durationMs":8120,"error":"src/answer.ts(41,3): error TS2322: ..."}
```

Event types today: `run.started`, `ticket.accepted`, `ticket.rejected`, `worktree.created`, `context.picked`, `context.skipped`, `model.called`, `edit.refused`, `edits.applied`, `gate.passed`, `gate.failed`, `run.finished`. These examples show the shape; no real run has produced them yet.

## 5. Data flow diagrams

### Ingest (`npm run ingest`, or automatically on first `npm start`)

```text
bakery-docs/*.md, *.txt
  |  src/ingest.ts      list files in a stable order, read each one
  v
chunks (500 characters, 100 overlap)
  |  src/chunk.ts       chunkText
  v
vectors (768 numbers each)
  |  src/llm.ts         embed via the embed provider: Gemini (gemini-embedding-001), OpenAI (text-embedding-3-small, 768 numbers) or Ollama (nomic-embed-text, "search_document: " prefix)
  v
table "chunks" in data/lancedb
     src/store.ts      writeChunks (replaces the whole table)
```

### Ask (web page or `npm run ask "question"`)

```text
question
  |  public/index.html (browser) -> src/server.ts: POST /api/ask, checks the input
  |  or src/ask.ts (command line)
  v
src/answer.ts  answerQuestion  (the one shared path)
  |  src/llm.ts         embed the question (RETRIEVAL_QUERY with Gemini, "search_query: " prefix with Ollama)
  |  src/store.ts       searchChunks: the 3 closest chunks by cosine similarity
  |  src/similarity.ts  distance -> score
  |  src/prompt.ts      buildPrompt: numbered passages + "answer only from these"
  |  src/llm.ts         generate with the answer provider: gemini-3.5-flash-lite, gpt-6-luna, claude-haiku-5-5 or llama3.2 (temperature 0 only where the provider accepts it: Gemini and Ollama)
  |  src/prompt.ts      refusal? then no sources; otherwise toSourceRefs
  v
{ answer, sources }  ->  shown by the page or printed by src/ask.ts
(src/telemetry.ts records a span for each stage)
```

### One milestone 1 factory run (`npm run factory -- 12`)

The Open Factory runtime (`npm run open-factory`) follows the stages in `factory/factory.yaml` instead; it needs `GEMINI_API_KEY` (or the key of whichever harness a worker names). See [`open-factory.md`](open-factory.md).

```text
 1. factory/llm.ts       load the shared settings; the chosen provider's key is required
 2. factory/ticket.ts    gh issue view 12 --json ...   (issue text never reaches a shell)
 3. factory/ticket.ts    trusted author? all sections present? Zod check  -- no: stop, "ticket-rejected"
 4. factory/run.ts       git worktree .factory/worktrees/issue-12, branch factory/issue-12
 5. factory/run.ts       write test/acceptance/issue-12.test.ts, format it, commit it (locked)
 6. factory/context.ts   pick AGENTS.md, hinted files, best-matching files, within the budget; only files git tracks
 7. factory/agent.ts     build the request (system prompt from factory/prompts/system.md)
    factory/llm.ts       ONE call to the model
 8. factory/agent.ts     parse SEARCH/REPLACE blocks; factory/guard.ts allowlist; apply all or nothing
                                                                        -- refused: stop, "edits-rejected"
 9. factory/run.ts       biome check --write on the changed files (a fix, not a gate)
10. factory/gates.ts     scrubbed environment; gates in order, stop at the first failure:
    factory/guard.ts       guard -> typecheck -> lint -> test -> build   -- failure: "gates-failed"
11. factory/run.ts       print the summary; leave the worktree for review     -- all pass: "passed"
    factory/events.ts    every step above is also appended to .factory/runs/issue-12/events.jsonl
                         and recorded as spans: factory.run > factory.attempt > chat, factory.edits.apply, factory.gate
```

## 6. Status and roadmap

Milestones M0 to M7 are the roadmap of the milestone 1 factory. The Open Factory rebuild has its own phases (details in [`open-factory.md`](open-factory.md), section 6):

| Open Factory phase | What it adds | Status |
| --- | --- | --- |
| 1 | Definition files in `factory/` and a schema check | **Built** |
| 2 | Runtime core in `factory-runtime/` (`npm run open-factory`) | **Built, never run for real** |
| 3 | Cloud: dev container, runner image, workflow, automations, secrets, network policy | Planned |
| 4 | `CONTRIBUTING.md`, rewritten guide; milestone 1 code removed | Planned |
| 5 | Scorers and benchmarks | Planned |

| Milestone | What it adds | Status |
| --- | --- | --- |
| M0 | The app, CI, `AGENTS.md`, the ticket form | **Built** |
| M1 | One-shot local factory run (this branch) | **Built, never run for real** |
| M2 | Self-repair (up to 3 attempts), guard also run in CI | Planned |
| M3 | `--publish` opens a pull request with the student's own `gh` login | Planned |
| M4 | `--watch` polls GitHub for issues labelled `factory` | Planned |
| M5 | Auto-merge after the owner approves the first few pull requests | Planned |
| M6 | Answer-quality evaluation | Planned |
| M7 | Other agents, a planner, a red-green check | Planned |

Every future app and monitoring feature, with sizes and a suggested order, is in [`docs/backlog.md`](../backlog.md).

Also planned: Langfuse tracing (United States region), Sentry and Grafana when the app is hosted, Docker isolation for the gates.

**Important:** neither factory has been **run for real**. Milestone 1 is verified only by offline tests that use a fake model server and throwaway git repositories. It has not called Gemini, read a real issue with `gh`, or edited the real app. The default model name `gemini-3.5-flash-lite` and Google's free limits must be checked before the first real run. Treat that run as a trial. The Open Factory runtime is likewise verified only with a fake harness.

## 7. Glossary

| Term | Meaning |
| --- | --- |
| **Acceptance test** | Test code in a ticket that fails today and must pass when the feature is done |
| **Biome** | The formatter and linter (style checker) we use |
| **Chunk** | A small piece of a document, about 500 characters |
| **CI** (continuous integration) | Checks GitHub runs automatically on every proposed change |
| **Cosine similarity** | A number showing how close two vectors point; higher means more similar meaning |
| **Embedding / vector** | A list of numbers (768 here) that stands for the meaning of a text |
| **Gate** | An automatic check that must pass: guard, typecheck, lint, test, build |
| **gh** | GitHub's command-line program |
| **Gemini** | Google's hosted language model, the default for the app and the factory |
| **gitleaks** | A scanner that finds accidentally committed secrets |
| **Guard** | The gate that re-checks the final list of changed files against the rules |
| **Inner loop / outer loop** | Edit-check-repair on the computer / ticket, pull request, CI, merge on GitHub |
| **JSON** (JavaScript Object Notation) | A text format for data; `.jsonl` means one JSON record per line |
| **LanceDB** | The local vector database |
| **Langfuse** | A dashboard for AI application traces (planned) |
| **Ollama** | A program that runs language models on your own computer; the optional offline choice for the app |
| **OpenTelemetry** | A standard way to record what a program does as traces and spans |
| **Open Factory Spec** | A published file-based format for describing a software factory (workers, stages, gates, automations); our rebuild follows it (`open-factory.md`) |
| **Pull request** | A proposed change that people review before it joins the main code |
| **RAG** (retrieval-augmented generation) | Find relevant text first, then have a model answer from it |
| **Scrubbed environment** | A reduced set of environment variables given to the gates, with secrets removed |
| **SEARCH/REPLACE block** | An edit written as file name, exact old text and new text |
| **Span** | One timed step in a trace |
| **Token** | A piece of text a model reads or writes, roughly four characters |
| **Vitest** | The test runner |
| **Worktree** | A second working folder of one git repository, on its own branch |
| **Zod** | A library that checks data has the expected shape |
