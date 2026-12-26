# Architecture and Data-Flow Pipeline

A high-level map of how Moonbeam Bakery Assistant moves data end to end: offline document ingestion, live customer questions, developer observability, and the automated software factory.

For deeper module-by-module design notes, see [`rag-app.md`](rag-app.md), [`monitoring.md`](monitoring.md), [`factory.md`](factory.md), and [`open-factory.md`](open-factory.md).

**Contents**

1. [Offline Ingestion (Before Any User Request)](#1-offline-ingestion-before-any-user-request)
2. [Live Request Data Flow (Client -> Stack -> Client)](#2-live-request-data-flow-client---stack---client)
3. [Developer Perspective and Monitoring Stack](#3-developer-perspective-and-monitoring-stack)

---

## 1. Offline Ingestion (Before Any User Request)

Before the app can answer questions, it turns the bakery's documents into searchable vectors and stores them locally.

```text
bakery-docs/ (*.md, *.txt)
  │  listDocFiles() sorts filenames deterministically (src/ingest.ts)
  ▼
chunkText() (src/chunk.ts)
  │  normalizes line endings; 500-character windows, 100-character overlap
  ▼
embed("document", texts) (src/llm.ts -> src/providers/*)
  │  converts each chunk to a 768-number vector via EMBED_PROVIDER
  ▼
writeChunks() + writeIndexInfo() (src/store.ts)
  ├─► data/lancedb/ (table "chunks": id, source, index, text, vector)
  └─► data/lancedb/embedder.json ({ provider, model, dimensions })
```

- **Document loading (`src/ingest.ts`):** `listDocFiles` reads `.md` and `.txt` files from `bakery-docs/` (`history.md`, `location-and-contact.md`, `menu.md`, `opening-hours.md`, `staff-policies.txt`) sorted by filename so chunk order never depends on filesystem order.
- **Chunking (`src/chunk.ts`, `src/config.ts`):** `chunkText` converts Windows line endings (`\r\n`) to `\n` and splits each file into overlapping windows of `500` characters (`CHUNK_SIZE`) with `100` characters of overlap (`CHUNK_OVERLAP`). Each chunk gets a stable identifier such as `menu.md#0`.
- **Embedding (`src/llm.ts` -> `src/providers/*`):** `embed` sends chunk text to the active `EMBED_PROVIDER` (which defaults to `LLM_PROVIDER`, except `claude` and `grok` default to `gemini`, and `anthropic` requires `EMBED_PROVIDER` to be set explicitly). All embedding providers produce 768-dimensional vectors. The size is fixed in code (Gemini and OpenAI are asked for 768; `nomic-embed-text` makes 768), and `LLM_EMBED_MODEL` changes only the model name, never the size:

| `EMBED_PROVIDER` | Default model | Vector size | Notes |
| --- | --- | --- | --- |
| `gemini` (default, and used by `claude` and `grok`) | `gemini-embedding-001` | 768 | Uses `RETRIEVAL_DOCUMENT` / `RETRIEVAL_QUERY` task types; up to 100 texts per batch |
| `ollama` (optional, local/offline) | `nomic-embed-text` | 768 | Prepends `search_document: ` / `search_query: `; no key required |
| `openai` (optional) | `text-embedding-3-small` | 768 | Requests 768 dimensions; up to 2,048 texts per batch |

- **Vector storage (`src/store.ts`):** `writeChunks` overwrites the `chunks` table inside the local embedded vector database LanceDB (`data/lancedb` by default) with chunk text, metadata (`id`, `source`, `index`), and vectors. `ingest` first removes the old `data/lancedb/embedder.json`, and `writeIndexInfo` writes a new one beside the table only after the chunks are saved, to pin the provider, model, and vector dimensions used to build the index. If ingest stops halfway, no `embedder.json` is left, so questions fail with "Run: npm run ingest" and `npm start` re-ingests by itself.
- **When ingestion runs:** Run explicitly with `npm run ingest` after changing documents or switching `EMBED_PROVIDER`. `npm start` (`src/start.ts`) also runs `ingest` automatically when `data/lancedb/embedder.json` does not exist yet.

---

## 2. Live Request Data Flow (Client -> Stack -> Client)

Every customer question flows through one shared RAG (Retrieval-Augmented Generation) pipeline (`answerQuestion` in `src/answer.ts`) from input validation to clickable source passages.

```text
Browser (public/index.html)
  │  POST /api/ask  {"question": "..."}
  ▼
Web Server (src/server.ts, Node.js 26 on 127.0.0.1:2253)
  │  Host check, Content-Type check, 10,000-byte body limit, 500-character limit
  ▼
RAG Orchestrator (answerQuestion in src/answer.ts)   ◄── also called by command line (src/ask.ts)
  │  1. assertLlmReady() + assertIndexMatches() against embedder.json
  │  2. embed("query", [question])       ──► active embedding provider
  │  3. searchChunks(dbPath, vector, 3)  ──► LanceDB flat cosine search (src/store.ts)
  │  4. buildPrompt(question, chunks)    ──► grounded prompt + refusal rule (src/prompt.ts)
  │  5. generate(settings, prompt)       ──► active answer provider (src/providers/*)
  ▼
Web Server (src/server.ts)
  │  attaches /api/passage?id=<encoded> source links; returns { answer, sources }
  ▼
Browser (public/index.html)
  │  renders text via textContent + source links (target="_blank", rel="noopener noreferrer")
  │  click on source ──► GET /api/passage?id=... ──► getChunk() in LanceDB ──► { id, source, text }
```

### Step-by-step path

1. **Browser (`public/index.html`):** Plain HTML (HyperText Markup Language), CSS (Cascading Style Sheets), and vanilla JavaScript with no bundler or framework. The form enforces `maxlength="500"`, trims the input, and submits a JSON (JavaScript Object Notation) payload (`{"question": "..."}`) to `POST /api/ask`.
2. **HTTP (Hypertext Transfer Protocol) Server (`src/server.ts`):** Built on Node.js 26's `node:http` module (native TypeScript type stripping) and bound exclusively to `127.0.0.1` (`HOST`, default port `2253`). Every request passes through server-side boundary checks:
   - Rejects any `Host` header other than `127.0.0.1` or `localhost` (optional port) with `403` to block DNS (Domain Name System) rebinding attacks.
   - Adds `cache-control: no-store` to every response and maps invalid methods to `405` and unknown routes to `404`.
   - Exposes four routes:

| Route | Method | Validation and response |
| --- | --- | --- |
| `/` | `GET` | Serves `public/index.html` (`text/html; charset=utf-8`) |
| `/api/health` | `GET` | Returns `200` `{"status":"ok"}` |
| `/api/ask` | `POST` | Requires `Content-Type: application/json` (`415` otherwise), body at most `10,000` bytes (`413`), and non-empty string `question` up to `500` characters (`400`) |
| `/api/passage` | `GET` | Requires query parameter `id` (`400` if missing); returns `200` `{ id, source, text }` or `404` |

3. **RAG Orchestrator (`src/answer.ts`):** `answerQuestion` is the single answering path shared by the web server and the CLI (command-line interface) command `npm run ask "..."` (`src/ask.ts`). Before making any model call, it verifies that both the answer and embedding providers are ready (`assertLlmReady` in `src/llm.ts`) and that `data/lancedb/embedder.json` matches the active embedding provider and model (`assertIndexMatches` in `src/store.ts`, failing fast with `503` on mismatch).
4. **Query Embedding (`src/llm.ts`):** Calls `embed(settings, "query", [question])` to convert the customer's question into a 768-dimensional vector using the configured embedding provider.
5. **Vector Retrieval (`src/store.ts`):** `searchChunks` runs a flat (exact) nearest-neighbor search in LanceDB's `chunks` table using cosine distance and returns the top `3` (`TOP_K` in `src/config.ts`) passages with cosine similarity scores (`distanceToScore` in `src/similarity.ts`).
6. **Prompt Assembly (`src/prompt.ts`):** `buildPrompt` formats the retrieved passages as `[1]`, `[2]`, `[3]` with their source filenames, instructs the model to answer using **only** that context and cite passages like `[1]`, and requires the exact refusal sentence (`I don't know based on the provided documents.`) whenever the context does not contain the answer.
7. **Generation (`src/llm.ts` -> `src/providers/*`):** `src/llm.ts` looks up the active provider in the single map at `src/providers/index.ts` (overridable via `LLM_MODEL`):
   - **`gemini` (default, `src/providers/gemini.ts`):** Direct HTTPS (Hypertext Transfer Protocol Secure) `fetch` call to Google Gemini (`gemini-3.5-flash-lite` at temperature `0`) with zero vendor SDKs (software development kits) and a 3-minute timeout (`REQUEST_TIMEOUT_MS`).
   - **`claude` (optional, `src/providers/claude.ts`):** Spawns the Claude Code CLI (`claude -p --output-format json --model claude-opus-5-5 --tools "" --disable-slash-commands --no-session-persistence`) with the prompt on standard input, running on the user's Claude subscription. Strips `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` case-insensitively from the child process environment so it can never bill an API (application programming interface) key.
   - **`ollama` (optional, local, `src/providers/ollama.ts`):** Direct `fetch` to `OLLAMA_HOST` (`http://localhost:11434`, default model `llama3.2`, temperature `0`) with no key and no network calls outside the local machine.
   - **Other cloud providers (`openai` `gpt-6-luna`, `grok` `grok-4.7`, `anthropic` `claude-haiku-5-5`):** Direct HTTPS `fetch` calls with zero vendor SDKs and a 3-minute timeout (`REQUEST_TIMEOUT_MS`).
   - If the returned text contains the exact refusal sentence (`REFUSAL`), `answerQuestion` returns an empty `sources` array so the page never shows misleading citations next to a refusal.
8. **Response and Clickable Sources (`src/server.ts`, `public/index.html`, `src/store.ts`):** `src/server.ts` attaches `url: "/api/passage?id=" + encodeURIComponent(s.id)` to each source and returns `{ answer, sources }` as JSON. `public/index.html` renders all response text via `textContent` (defense against XSS (cross-site scripting)) and turns each relative `/` source URL (Uniform Resource Locator) into a link with `target="_blank"` and `rel="noopener noreferrer"`. Clicking a source hits `GET /api/passage?id=<encoded>`, which calls `getChunk()` in `src/store.ts` to read that exact row from LanceDB and return `{ id, source, text }`.

---

## 3. Developer Perspective and Monitoring Stack

### Distributed Tracing (`src/telemetry.ts`, OpenTelemetry)

The app uses manual OpenTelemetry spans (`withSpan`) only, with no auto-instrumentation. When `OTEL_TRACES_EXPORTER=none` (the code default) and no Langfuse or OTLP (OpenTelemetry Protocol) endpoint is configured, telemetry installs nothing and spans are zero-cost no-ops.

Five application files create spans: `src/server.ts`, `src/ask.ts`, `src/answer.ts`, `src/ingest.ts`, and `src/llm.ts` (under service name `moonbeam-bakery-assistant`):

```text
POST /api/ask   (or "ask" from npm run ask)
├── embeddings <embedModel>
├── retrieval
├── prompt.build
└── text_completion <chatModel>

GET /api/passage

ingest
├── embeddings <embedModel>   (one per file)
└── lancedb.write
```

- **Privacy guard:** API keys, headers, raw vectors, environment variables, and separate chunk-text attributes are never recorded on spans. Question, prompt, and answer text are omitted by default (`TRACE_CONTENT=false` in code; `.env.example` sets `true` for local learning) and attached only through `setContent`, capped at `4,000` characters (`MAX_CONTENT_CHARS`).
- **Dual OTLP export:** Both exporters below use standard OTLP over HTTP (no vendor SDK) and can run at the same time alongside optional `OTEL_TRACES_EXPORTER=console` JSON output:
  - **Langfuse:** Enabled when both `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` are set (exports to `<LANGFUSE_BASE_URL>/api/public/otel/v1/traces`). Provides the LLM (large language model) view: prompt and answer quality (when `TRACE_CONTENT=true`), token counts, and model latency.
  - **Grafana Cloud Tempo (or any standard OTLP endpoint):** Enabled via `OTEL_EXPORTER_OTLP_ENDPOINT` and `OTEL_EXPORTER_OTLP_HEADERS` (exports to `<endpoint>/v1/traces`). Provides the systems view: end-to-end request waterfall, HTTP status codes, and retrieval versus generation bottlenecks.
- **Chat-integrated querying:** Developers who configure optional MCP (Model Context Protocol) servers (such as `langfuse` and `tempo`) in their coding client can inspect those same traces directly from chat.

### Local Token Ledger (`src/usage.ts`, `src/show-usage.ts`)

- `src/llm.ts` calls `recordUsage` after every `embed` and `generate` call, appending one JSON line (timestamp, provider, model, kind, input/output token counts or `null` when unreported, and command name) to `data/usage.jsonl`. Before the first append in each process, lines older than 90 days (`USAGE_KEEP_DAYS`) are dropped by writing a temporary file and renaming it over the log. Logging errors warn and never break an answer.
- `npm run usage [-- --days N]` summarizes today's usage and a rolling window (default `28` days, Pacific Time calendar days) per provider and model. This ledger tracks local app calls only; factory runs measure their own token usage separately.

### Verification and CI (Continuous Integration)

- **Local verification (`npm run verify`):** Runs four sequential gates in `factory-runtime/gates.ts`, cheapest first:
  1. `typecheck` (`tsc --noEmit`)
  2. `lint` (`biome ci .`)
  3. `test` (`npm run test:unit` — fast, offline Vitest suites using fake HTTP servers and fake CLI shims in `test/helpers/` plus throwaway Git repositories, requiring zero keys and zero live model calls)
  4. `build` (`tsc -p tsconfig.build.json` into `dist/`)
- **Browser tests (`npm test`):** Runs unit tests followed by the Playwright Chromium suite (`browser/app.spec.ts`) and builds a screenshot gallery.
- **GitHub Actions:**
  - [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml): Runs on pull requests, pushes to `main`, and manual `workflow_dispatch` (used by the factory on new branches). Executes `check` and `browser screenshots` across `ubuntu-latest`, `windows-latest`, and `macos-latest`, posts the screenshot table in a pull request comment on same-repository pull requests (`screenshots-comment`), and runs `gitleaks (secret scan)` over repository history. Uses `GEMINI_API_KEY` on same-repository pull requests when set (otherwise fake Gemini); manual `workflow_dispatch` runs omit the secret so factory branches never receive it.
  - [`.github/workflows/ci-full.yml`](../../.github/workflows/ci-full.yml): Started manually (`workflow_dispatch`) to run `check` and `browser screenshots` across Ubuntu, Windows, and macOS with `GEMINI_API_KEY` on a trusted branch.

### Software Factory (`factory/`, `factory-runtime/`, `.github/workflows/factory*.yml`)

The software factory implements the Open Factory Spec (`factory/factory.yaml`, `factory/stages/`, `factory/workers/`) using a TypeScript runtime (`factory-runtime/`) to turn a plain-language GitHub issue into a tested draft pull request.

```text
GitHub Issue / Label / "/factory" Comment / Main Push Retry
  │
  ▼
Cloud Gate (.github/workflows/factory.yml -> gate job on ubuntu-latest)
  │  factory-runtime/trigger.ts (Node built-ins only): verifies author trust, prevents duplicate runs
  ▼
Self-Hosted Runner (build job on local machine, concurrency: factory-issue-<N>)
  │  prechecks Claude Code (default) or Ollama; runs npm ci; fetches issue via `gh api`
  │  creates isolated Git worktree (.factory/worktrees/issue-<N>, branch factory/issue-<N>)
  ▼
Open Factory Spec Pipeline (factory-runtime/run.ts + factory/factory.yaml)
  1. triage (foreman, read-only)      ──► code-facts.ts + spec (or "factory: needs info")
  2. write-tests (test-writer)        ──► writes & locks failing test/acceptance/issue-<N>.test.ts
  3. implement (implementer)          ──► edits src/**, public/**, new test/ until npm run verify passes
  4. handoff (foreman, read-only)     ──► short pull request summary
  5. branchProblems()                 ──► verifies full branch diff against guard.ts rules
  ▼
Publish and Monitor (factory.yml + factory-runtime/report.ts)
  ├─► pushes branch, opens/updates draft pull request ("Closes #<N>"), triggers ci.yml
  ├─► posts code-measured issue comment (time, turns, tokens, checks, spec) + one status label
  ├─► uploads .factory/runs/issue-<N>/ artifact (events.jsonl, redacted logs, reports)
  └─► emits OpenTelemetry spans (factory.run -> factory.stage -> invoke_agent <harness>)
```

- **GitHub -> Cloud Gate:** [`.github/workflows/factory.yml`](../../.github/workflows/factory.yml) listens for trusted-author issue creation (the gate adds the `factory` label), `factory` label addition, edits on `factory` + `factory: needs info` issues, `/factory` comments by trusted users on `factory`-labelled issues, and manual `workflow_dispatch`. On pushes to `main`, [`.github/workflows/factory-retry.yml`](../../.github/workflows/factory-retry.yml) runs on `ubuntu-latest` and automatically re-dispatches open `factory` + `factory: failed` issues (at most `2` automatic retries per issue). The `gate` job runs `factory-runtime/trigger.ts` (Node built-ins only, no `npm ci`) on GitHub-hosted `ubuntu-latest` to enforce author trust and avoid double-runs.
- **Self-Hosted Runner and Ingestion:** The `build` job runs on the owner's `self-hosted` runner (which connects outbound to GitHub over HTTPS) under concurrency group `factory-issue-<N>`. It prechecks Claude Code (`FACTORY_AGENT=claude` default, verifying sign-in and refusing if `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` is set) or Ollama (`FACTORY_AGENT=ollama`, verifying server health and `qwen2.5-coder:14b`), runs `npm ci`, and launches `node factory-runtime/run.ts <N>`. The runtime reads the issue via `gh api` (`factory-runtime/ticket.ts`), re-checks author trust, and creates an isolated Git worktree at `.factory/worktrees/issue-<N>` on branch `factory/issue-<N>` (`factory-runtime/worktree.ts`).
- **Open Factory Spec Pipeline (`factory/factory.yaml`):**
  1. **`triage`:** Read-only. `factory-runtime/extensions/code-facts.ts` collects source files, exported signatures, and pinned tests first; the model either asks plain-language questions (ending with `factory: needs info`) or outputs `ready` and a plain spec, checked by `token-budget` and soft check `spec-aim`.
  2. **`write-tests`:** Writes one failing acceptance test (`test/acceptance/issue-<N>.test.ts`), checked by `token-budget`, `files-changed`, `acceptance-test-only`, `acceptance-test-matches-spec`, `acceptance-test-is-real`, and `acceptance-test-fails` (with a compile gate), then commits and locks the test file.
  3. **`implement`:** Edits only allowed paths (`src/**`, `public/**`, and new files under `test/`, enforced by `factory-runtime/guard.ts`; never edits locked acceptance tests, existing tests, `factory/`, `factory-runtime/`, `docs/`, `bakery-docs/`, or `.github/`), verified by `token-budget`, `files-changed`, `protected-paths`, `locked-test-unchanged`, and `verify` (`npm run verify`).
  4. **`handoff`:** Read-only. Produces a short summary for the pull request (runs only after all prior stages pass).
  - After the final stage, `branchProblems` (`factory-runtime/checks.ts`) verifies every file changed across the whole branch.
- **Output and Monitoring:**
  - On success, `factory.yml` pushes `factory/issue-<N>`, opens or updates a draft pull request (`Closes #<N>`), and triggers `ci.yml` on the branch via `workflow_dispatch`.
  - `factory-runtime/report.ts` writes a code-measured issue comment (result, stage path, timing, turns, tokens, API-equivalent price for Claude subscription runs, check results, changed and thrown-away files, code facts, model spec, and model summary), and the workflow sets exactly one status label (`factory: done`, `factory: needs info`, or `factory: failed`).
  - The workflow uploads `.factory/runs/issue-<N>/` (`events.jsonl`, redacted agent logs, `comment.md`, `result.json`, and `pull-request.md`) as artifact `factory-issue-<N>` in the GitHub Actions UI (user interface).
  - The runtime records OpenTelemetry spans (`factory.run` -> `factory.stage` -> `invoke_agent <harness>`, `factory.check`, `factory.gate`) using `src/telemetry.ts` under service name `moonbeam-software-factory`. Today `factory-runtime/run.ts` outputs these spans to the console when `OTEL_TRACES_EXPORTER=console` (otherwise silent); exporting factory traces to Langfuse and Grafana Cloud Tempo via OTLP is tracked as backlog item `F4` in [`../backlog.md`](../backlog.md).
