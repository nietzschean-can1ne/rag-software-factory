# Design: the Moonbeam Bakery Assistant (the RAG app)

Status: approved, implemented as version zero (milestone 0). Decisions dated 2026-12-12.

## Product

A customer help chat on a web page. It answers only from the bakery's own documents and shows the source of every answer. By default it uses Gemini (Google's hosted model) with one free API (application programming interface) key from Google AI Studio, so it needs the internet. With Ollama (a program that runs models on the user's own computer) as the optional provider it runs entirely offline with no sign-up. The web server itself always runs only on the user's computer.

## Principles

- Two model roles, both reached only through `src/llm.ts`, which hands the work to one small provider file in `src/providers/`: the **Librarian** (an embedding model that turns text into vectors) and the **Writer** (a chat model that writes the answer). Everything else is plain TypeScript.
- Small and deterministic: pure functions for chunking, similarity and prompt building; sorted file order; temperature 0.
- The fast Vitest suite never needs a real model: unit tests plus end-to-end tests run against a fake Gemini and a fake Ollama HTTP server (`node:http`), which keeps it fast, free, deterministic and usable by forks without a key. Why each fake exists: fake Gemini and fake Ollama for fast offline app tests; the fake model for scripted factory tests; the temporary git repository is real git. The Playwright browser test (`browser/app.spec.ts`) uses real Gemini when `GEMINI_API_KEY` is set and the fake otherwise; CI can run it on Ubuntu, Windows and macOS and show screenshots on each pull request (decision 2026-12-14), but that is turned off since 2026-12-15 to speed up checks.
- Minimal dependencies: LanceDB and OpenTelemetry at runtime; the Node standard library for everything else (native `fetch`, `node:http`).

## Technology

| Choice | Decision |
| --- | --- |
| Language | TypeScript on Node 26 (`engines >=26`, `.nvmrc`). Node's built-in type stripping runs `.ts` files in development; imports use `.ts` extensions; `erasableSyntaxOnly` forbids `enum` and `namespace`. |
| Build | `tsc` compiles `src/` to `dist/` (gitignored). `tsc --noEmit` is the typecheck. |
| Tests | Vitest. |
| Lint and format | Biome. |
| Vector store | LanceDB (`@lancedb/lancedb`), embedded, exact (flat) search by cosine similarity. |
| Models | **Decision (2026-12-14): Gemini is the default provider, Ollama is the optional offline choice**, picked with `LLM_PROVIDER=gemini\|openai\|anthropic\|ollama` (`src/llm.ts` delegates to the matching file in `src/providers/`; adding a provider means one new file and one line in `src/providers/index.ts`). **Decision (2026-12-15): OpenAI and Claude were added**, each with its company's standard key (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`), both needing prepaid API credits. `EMBED_PROVIDER` (default: `LLM_PROVIDER`) picks the provider that makes vectors separately, because Claude has no embedding model; `LLM_MODEL` and `LLM_EMBED_MODEL` override the default models. OpenAI: `text-embedding-3-small` asked for 768 dimensions with the `dimensions` parameter (so the database stays the same) and `gpt-6-luna` through `/v1/chat/completions`. Claude: `claude-haiku-5-5` through `/v1/messages` (headers `x-api-key` and `anthropic-version`); both omit temperature because current models reject or ignore it. Gemini: `gemini-embedding-001` (768 dimensions, task types `RETRIEVAL_DOCUMENT` and `RETRIEVAL_QUERY`) and `gemini-3.5-flash-lite` for answers, called with plain `fetch` against `https://generativelanguage.googleapis.com/v1beta` (`:batchEmbedContents`, `:generateContent`, key in the `x-goog-api-key` header); no software development kit (SDK). Ollama: `nomic-embed-text` (with `search_document: ` and `search_query: ` prefixes) and `llama3.2`. Temperature 0 for both. Why Gemini first: one free Google AI Studio key and no model download. Cost: text goes to Google, internet is needed, free-tier rate limits apply, and Google may use free-tier data. |
| Vector database and provider | The database folder holds `embedder.json` (the **embed** provider, its model, dimensions); the answer provider is not recorded, because changing it never changes the vectors. `npm run ingest` rebuilds everything and rewrites it; asking with a different provider or model is refused with "Re-run: npm run ingest" (HTTP 503), because vectors from different models cannot be compared. |
| Web | Node's built-in `http` server, one plain HTML and JavaScript page. No framework. |
| Settings | Environment variables; a gitignored `.env` loaded with `node --env-file-if-exists=.env`; a committed `.env.example`. |

## Layout

```text
bakery-docs/        menu.md, opening-hours.md, location-and-contact.md, staff-policies.txt, history.md (the corpus)
public/index.html   the chat page
src/                config, types, chunk, similarity, prompt, llm, store, answer,
                    ingest, ask, server, start, open-browser, telemetry
browser/            Playwright browser test, screenshot paths and gallery runner
test/               unit tests, store test, telemetry test, end-to-end tests
test/helpers/       fakeGemini.ts, fakeOpenAi.ts, fakeAnthropic.ts, fakeOllama.ts, fakeModel.ts, tempRepo.ts, ticketBody.ts, run.ts
docs/design/        these documents
.github/            workflows/ci.yml, ISSUE_TEMPLATE/factory-feature.yml
```

## Data flow

**Ingest** (`npm run ingest`): list `.md` and `.txt` files in `bakery-docs/` (sorted) -> normalize line endings -> cut into chunks of 500 characters with 100 characters of overlap -> embed each file's chunks with the `search_document: ` prefix -> write rows `{id, source, index, text, vector}` to the LanceDB table `chunks` (overwriting any previous table).

**Ask** (`POST /api/ask` or `npm run ask`): embed the question (task type `RETRIEVAL_QUERY` with Gemini, `search_query: ` prefix with Ollama) -> LanceDB returns the 3 chunks with the highest cosine similarity -> build the prompt -> the chat model (`gemini-3.5-flash-lite`, or `llama3.2` with Ollama) writes the answer -> return `{answer, sources}`. Both entry points call the same function, `answerQuestion` in `src/answer.ts`.

Chunk ids look like `menu.md#2`. The prompt numbers the chunks `[1]` to `[3]` and tells the model to cite them. The code (not the model) produces the Sources list, so sources can never be invented. When the answer is the refusal sentence, the sources list is empty.

## Prompt rules

- Answer only from the CONTEXT.
- If the CONTEXT does not contain the answer, reply exactly: `I don't know based on the provided documents.`
- Cite passages like `[1]`.

## Commands

| Command | Behaviour |
| --- | --- |
| `npm start` | Build, ingest if the LanceDB data folder is missing, start the server on `127.0.0.1`, print the URL, open the browser (`start`, `open` or `xdg-open`; skipped when `CI` or `NO_OPEN` is set). |
| `npm run ingest` | Rebuild the vector database from `bakery-docs/`. |
| `npm run ask "question"` | Answer in the terminal; prints a Sources list with scores. |
| `npm run test:unit`, `npm run typecheck`, `npm run lint`, `npm run build` | Individual gates. |
| `npm run verify` | All gates: typecheck, lint, test, build. |

## Server

- `GET /` serves the chat page.
- `POST /api/ask` with `{"question": "..."}` returns `{"answer": "...", "sources": [{"id", "source", "score"}]}`.
- Input is validated: the body must be JSON (at most 10 KB), `question` must be a non-empty string of at most 500 characters. Errors use friendly messages and the right status: 400 bad input, 405 wrong method, 415 wrong content type, 403 a Host header that is not 127.0.0.1 or localhost (blocks DNS rebinding), 400 also for a malformed request target, 413 when the body is over 10 KB, 503 when the provider cannot be used (the Gemini key is missing or rejected, Gemini says too many requests were sent (its rate limit, HTTP 429), Gemini or Ollama is unreachable, an Ollama model is missing, the documents are not ingested yet, or the database was built with another provider or model), 502 for other Gemini or Ollama errors, 500 for anything unexpected (details stay in the server log).
- Port **2253** (B-A-K-E on a phone keypad), override with `PORT`. It binds to `127.0.0.1` only. If the port is taken, the process exits with a message naming `PORT`. The number avoids 3000, 5173, 8080, 8000, 5000 (macOS AirPlay), 6006, 11434 (Ollama) and the ephemeral and reserved ranges above 32768.

## Settings

`LLM_PROVIDER` (`gemini`, `openai`, `anthropic` or `ollama`; default `gemini`), `EMBED_PROVIDER` (default `LLM_PROVIDER`; required with `anthropic`), `LLM_MODEL`, `LLM_EMBED_MODEL`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` (each required when that provider is used), `GEMINI_BASE_URL`, `OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL` (tests only), `OLLAMA_HOST` (default `http://localhost:11434`), `DOCS_DIR` (`bakery-docs`), `DB_PATH` (`data/lancedb`), `PORT` (`2253`), `NO_OPEN`, `OTEL_TRACES_EXPORTER`, `OTEL_SERVICE_NAME`, `TRACE_CONTENT`. Chunk sizes are constants in `src/config.ts` and model names are constants in each provider file, not settings. `.env.example` also documents the future `LANGFUSE_*` keys; Langfuse is not used in version zero. Owner rule: always use the United States region (`LANGFUSE_BASE_URL=https://us.cloud.langfuse.com`).

Secrets: `.env` is gitignored; CI uses GitHub Actions secrets; the gitleaks binary scans every pull request; factory agents never receive real keys.

## Tests

The fast suite is offline, with `test/helpers/fakeGemini.ts` (the default provider), `fakeOpenAi.ts`, `fakeAnthropic.ts` and `fakeOllama.ts`: it embeds text by hashing words into 768 buckets, answers generation requests with a configurable reply, records every request, and can simulate a missing model (Ollama) or a rejected key and a rate limit (Gemini).

- Browser (Playwright, `npm test` runs it after the Vitest suite and builds a gallery page; `verify` and CI's `check` job run only `npm run test:unit`): start the app, open the page, type a question answered in `bakery-docs/`, wait for the answer, and save three screenshots (`01-page-loaded`, `02-question-typed`, `03-answer-shown`) to `screenshots/<branch>-<short commit>/<os>/`. Loose answer checks only; screenshots are stamped "real Gemini" or "fake Gemini".
- Unit: `chunkText` (boundaries, overlap, CRLF, empty, invalid overlap); cosine similarity (identical, perpendicular, opposite, zero vector, mismatched length); prompt snapshot; source formatting.
- Store: LanceDB scores match the reference cosine similarity; overwrite replaces data.
- End to end: spawn the real `ingest` and `ask` commands and the real server process; check request contents (prefixes, models, temperature 0, top 3), validation errors, friendly Gemini and Ollama errors, the refusal path, and the port-in-use message.
- Telemetry: see [monitoring.md](monitoring.md).

## Corpus

A fictional Moonbeam Bakery: the Comet Croissant ($4.50, cardamom), free Wi-Fi password `stardust42`, founded in 2019 by Ada Crumb, the oven called "Big Bertha". A question outside the corpus must produce the refusal sentence.

## Non-goals for version zero

No framework, streaming, chat history, PDF or HTML ingestion, model providers other than Gemini, OpenAI, Claude and Ollama, re-ranking, incremental ingest, command-line flags, Docker, evaluation harness, or hosting beyond the local computer.

## Future tickets for the factory

Customer and owner requests, each a ticket: clickable sources, streaming answers, chat history, PDF upload, an allergen filter, a minimum-score cut-off, an approximate-nearest-neighbour vector index, hybrid keyword (BM25) search, re-ranking, recursive and Markdown-aware chunking, inline citation validation, PDF ingestion, documents in subfolders, incremental re-ingest by content hash, and one ticket per command-line option (`--top-k`, `--min-score`, `--model`, `--filter`, `--show-context`, `--json`, `--stream`). Public hosting (Gemini plus a free host, then Sentry and Grafana) is a later project.
