# Backlog: what is still open

The owner's menu of future work for the Moonbeam Bakery Assistant, its monitoring and the factory. Only open items are listed; a built feature is deleted from here (the git history keeps it). Checked against the code and against the open GitHub issues and pull requests on 2026-12-18: there are no open issues and no open factory pull requests (pull requests 60 through 68 are merged: read-before-edit, spec stage rounds 1 and 2, documentation rewrites, hosted factory models, first-launch app model picker, Claude Code factory default, and tidy issue comments). Nothing below is a promise.

Already built, so not listed: clickable sources (issue 22, pull request 59), the health check route (issue 50, pull request 53), Langfuse export and the OTLP (OpenTelemetry Protocol) exporter, the `npm run usage` token log, six answer providers (Gemini, Claude Code, Ollama, OpenAI, Grok and Anthropic application programming interface (API)) with first-launch model selection, and automatic retry of failed factory issues.

Tickets are plain-language GitHub issues (see [`factory-guide.md`](factory-guide.md)). For the words used here see the glossary in [`design/README.md`](design/README.md).

## How to read the tables

- **Size.** Small: one or two files. Medium: several files and several new tests. Large: many files, a design decision, or a new kind of data. Rough guesses from reading `src/`.
- **Factory fit.** The factory may change only `src/**` and `public/**` and add new test files under `test/` (`factory-runtime/guard.ts`). It cannot change `package.json` or the lockfile (no new dependency), `bakery-docs/`, `docs/`, `.env.example`, `.github/` or existing tests.
  - **Fits:** only allowed files, no dependency.
  - **Partly:** needs a human for one piece (a new setting in `.env.example`, a document change, a decision).
  - **Needs a dependency** or **Not yet** (an account, a key, another item first): a person must do the first step.
- **Be honest about the model.** "Fits" means allowed, not easy. The factory now defaults to Claude Code (`claude-opus-5-5`), which is much stronger, while in Ollama mode (`FACTORY_AGENT=ollama`, `qwen2.5-coder:14b`) a small local model built a one-place change from plain words but a change across several files passed only with a code-like "Where to change it" section ([`design/factory.md`](design/factory.md) section 9). Prefer one item per ticket, and in Ollama mode expect to add that section to a Medium or Large item.

## App

| ID (identifier) | Feature | What you would see | Size | Files it likely touches | Dependency? | Factory fit |
| --- | --- | --- | --- | --- | --- | --- |
| A2 | Streaming answers | The answer appears word by word. `answerQuestion` must stay the single path | Large | `src/llm.ts` and `src/providers/*`, `src/answer.ts`, `src/server.ts`, `public/index.html` | No | Fits, but large |
| A3 | Chat history | Earlier questions are remembered, so "and on Sunday?" makes sense. Needs a decision: how much history, and does it change the search? | Large | `src/answer.ts`, `src/prompt.ts`, `src/server.ts`, `src/types.ts`, `public/index.html` | No | Partly (decision) |
| A4 | PDF (Portable Document Format) upload | A person uploads a PDF on the page and asks about it. Builds on D1 | Large | `src/server.ts`, `src/ingest.ts`, `src/store.ts`, `public/index.html` | Yes (a PDF reader) | Needs a dependency |
| A5 | Allergen filter | A customer picks an allergen and answers never recommend items with it. A health promise: it must fail safe ("ask the staff") and never claim certainty the documents do not give | Medium | `src/answer.ts`, `src/prompt.ts`, `src/store.ts`, `bakery-docs/menu.md` (mark allergens), `public/index.html` | No | Partly (document change and a decision) |

## Search and answer quality

| ID | Feature | What you would see | Size | Files it likely touches | Dependency? | Factory fit |
| --- | --- | --- | --- | --- | --- | --- |
| S1 | Minimum-score cut-off | Weak matches are dropped, so unrelated questions get the refusal sentence and the model is not called (today `TOP_K` is always 3 with no score limit) | Small | `src/config.ts`, `src/answer.ts` | No | Fits |
| S2 | Nearest-neighbour index | Same answers, faster with thousands of passages (today `searchChunks` compares every row) | Medium | `src/store.ts`, `src/ingest.ts` | No (LanceDB builds indexes) | Fits |
| S3 | Hybrid keyword search (BM25, Best Match 25) | An exact word such as a product name finds its passage even when its meaning is not close | Large | `src/store.ts`, `src/answer.ts`, `src/ingest.ts`, a new `src/keyword.ts` | Probably no | Fits, but large |
| S4 | Re-ranking | The top passages are re-ordered by a second model check before the answer | Large | `src/answer.ts`, `src/llm.ts`, a new `src/rerank.ts` | No | Fits, but large |
| S5 | Markdown-aware chunking | Passages are cut at headings and paragraphs, not every 500 characters (`src/chunk.ts` cuts fixed windows today) | Medium | `src/chunk.ts`, `src/ingest.ts` | No | Fits (the ticket must say which existing chunk behaviour is replaced, because existing tests cannot change) |
| S6 | Citation validation | If the answer cites `[5]` but only three passages were given, the bad citation is dropped or flagged | Small | `src/answer.ts`, `src/prompt.ts` | No | Fits |

## Documents and ingest

| ID | Feature | What you would see | Size | Files it likely touches | Dependency? | Factory fit |
| --- | --- | --- | --- | --- | --- | --- |
| D1 | PDF ingestion | PDFs in `bakery-docs/` are searched like `.md` and `.txt` (`listDocFiles` accepts only those today) | Medium | `src/ingest.ts`, a new `src/pdf.ts` | Yes | Needs a dependency |
| D2 | Documents in subfolders | Files under `bakery-docs/seasonal/` are found, with ids such as `seasonal/menu.md#0` (`listDocFiles` reads one level today) | Small | `src/ingest.ts` | No | Fits |
| D3 | Incremental re-ingest | Only changed documents are re-embedded (`writeChunks` replaces the whole table today) | Large | `src/ingest.ts`, `src/store.ts` | No (Node can hash) | Fits (decide where hashes are kept) |

## Command line (`npm run ask`)

Today `ask` takes only the question (`src/ask.ts` joins its arguments). Each option is passed into `answerQuestion`, never copied into `ask.ts`.

| ID | Option | What you would see | Size | Dependency? | Factory fit |
| --- | --- | --- | --- | --- | --- |
| C1 | `--top-k` | Choose how many passages are fetched (Node's `util.parseArgs`) | Small | No | Fits |
| C2 | `--min-score` | Choose the weakest score to accept. After S1 | Small | No | Fits |
| C3 | `--model` | Choose the answering model | Small | No | Fits |
| C4 | `--filter` | Limit the search to some documents. The meaning needs an owner decision | Medium | No | Fits once decided |
| C5 | `--show-context` | Print the passages the model was given | Small | No | Fits |
| C6 | `--json` | Print the answer and sources as JSON (JavaScript Object Notation) | Small | No | Fits |
| C7 | `--stream` | Print the answer as it is written. After A2 | Medium | No | Fits |

## Monitoring

From [`design/monitoring.md`](design/monitoring.md). Never put vectors, keys or headers in spans.

| ID | Feature | What you would see | Size | Dependency? | Factory fit |
| --- | --- | --- | --- | --- | --- |
| T2 | Readable terminal tree | The console trace prints as an indented tree with timings | Small | No | Fits |
| T3 | `x-trace-id` header | `/api/ask` replies carry the trace id | Small | No | Fits |
| T4 | Thumbs up and down | A rating is attached to its Langfuse trace. Needs T3 and the page | Large | Probably | Not yet |
| T5 | Sentry for errors | Unexpected server errors reach Sentry | Medium | Yes | Not yet (account, key) |
| T6 | Grafana metrics | A dashboard shows questions and speed | Large | Yes | Not yet (account, key) |

## Factory

| ID | Item | Why | Notes |
| --- | --- | --- | --- |
| F1 | Make a plain multi-file ticket pass the spec stage in Ollama mode | Issue 22 passed in Ollama mode only with a code-like "Where to change it" section. After spec stage round 2 (pull request 64: `spec-aim` check, copyable test fix, deduplicated facts), plain issue 50 passes end to end, and plain issue 22 now passes `write-tests` in Ollama mode (`qwen2.5-coder:14b`) before failing at `implement` (default Claude Code mode passes plain issue 22) | The main open problem for local Ollama mode: help a small local model turn the aimed spec into a passing `implement` stage, then run issue 22 again with its plain text |
| F2 | Enforce the `networkPolicy` | `factory.yaml` lists hosts but nothing blocks others | Needs a design |
| F3 | Scorers and benchmarks from the spec | Grade finished runs, replay tasks at fixed commits, to measure the factory | Refused today (`support.ts`) |
| F4 | Factory traces in Langfuse | The run trace is already recorded; sending it needs the same keys as the app | Small |

## Later project

| ID | Project | Notes |
| --- | --- | --- |
| L1 | Public hosting | The assistant on the internet. Touches deployment, secrets, cost limits and abuse protection, and reverses the "runs on your computer" principle. Write a design document first, then add T5 and T6 |

## Suggested order

Small, easy to verify, no dependency, fits the factory, and a one-file change first: S1, C1, C6, D2, T3, then C2, C5, C3, S6, T2, S5, S2. Then C4 (after a decision), A2 and C7, S3, S4, D3, A3, A5, D1 then A4, and last T4 to T6 and L1.

## Keeping this file current

When an item becomes a ticket, put its issue number next to its ID. When it is built, delete its row and update the README and the design documents. If a design document gains a new later item, add it here.
