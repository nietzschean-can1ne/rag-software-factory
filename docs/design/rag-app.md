# Design: the Moonbeam Bakery Assistant (the RAG app)

The app answers a customer's question from a small set of documents about a fictional bakery, and shows which passages it used. **RAG** (retrieval-augmented generation) means: first *retrieve* the passages most related to the question, then have a model *generate* an answer from only those passages. The model never answers from memory, so it cannot invent opening hours that are not in the documents.

## 1. Flow

```
npm run ingest (also run by npm start when there is no database)
  bakery-docs/*.md, *.txt  ->  chunkText (500 characters, 100 overlap)
    -> embed (document side)  ->  LanceDB table, 768 numbers per chunk

a question (browser: POST /api/ask, or npm run ask "...")
  answerQuestion (src/answer.ts, the one path for both)
    -> embed the question (query side)
    -> searchChunks: the 3 closest chunks by cosine similarity
    -> buildPrompt: numbered passages, "answer ONLY from these", refusal sentence
    -> generate: the answering model (Gemini by default; see Decisions)
    -> { answer, sources }   (sources is empty when the answer is the refusal sentence)
```

An **embedding** is a list of numbers that places a text on a map of meaning; texts about similar things land close together. **Cosine similarity** measures how close two such lists are. **Chunking** cuts documents into overlapping pieces so one passage does not need to be a whole file.

## 2. Files

| File | Job |
| --- | --- |
| `src/config.ts` | Constants (`CHUNK_SIZE` 500, `CHUNK_OVERLAP` 100, `TOP_K` 3, `MAX_QUESTION_LENGTH` 500, `DEFAULT_PORT` 2253, `HOST` 127.0.0.1) and `loadSettings()`, which reads environment variables only |
| `src/chunk.ts`, `src/similarity.ts` | `chunkText`; `cosineSimilarity` and `distanceToScore` |
| `src/llm.ts` | The only module the rest of the app calls for `embed` and `generate`. Names no company: it picks the embed provider and the answer provider separately, adds the trace spans and records token usage |
| `src/providers/` | One file per provider (`claude.ts`, `gemini.ts`, `openai.ts`, `grok.ts`, `anthropic.ts`, `ollama.ts`) holding its models, HTTP (HyperText Transfer Protocol) calls and error advice. `types.ts` is the shared interface and `index.ts` the one map where providers are chosen |
| `src/store.ts` | The only code that talks to LanceDB: `writeChunks`, `searchChunks`, `getChunk`, and a check that the stored vectors were made by the model now configured |
| `src/prompt.ts` | `buildPrompt`, `toSourceRefs`, `formatSources`, and the refusal sentence "I don't know based on the provided documents." |
| `src/answer.ts` | `answerQuestion` |
| `src/ingest.ts`, `src/start.ts`, `src/open-browser.ts`, `src/ask.ts` | `npm run ingest`; `npm start` (ask which model answers on first launch, ingest if needed, listen, open the browser via `open-browser.ts`); `npm run ask` |
| `src/first-launch.ts` | The one-time question "Which model should answer questions?", using Node's built-in `readline`; saves `LLM_PROVIDER` in `.env` |
| `src/server.ts` | Node's built-in `http` server (no framework) |
| `src/errors.ts`, `src/types.ts` | `AppError` (a message safe to show, with an HTTP status); shared types `Chunk`, `ScoredChunk`, `SourceRef`, `Answer` |
| `src/telemetry.ts`, `src/usage.ts`, `src/show-usage.ts` | Tracing and the token log; see [`monitoring.md`](monitoring.md) |
| `public/index.html` | The chat page: plain HTML (HyperText Markup Language) and JavaScript, no build step |
| `bakery-docs/` | `menu.md`, `opening-hours.md`, `location-and-contact.md`, `history.md`, `staff-policies.txt`: the only knowledge the app has |

## 3. Decisions

| Topic | Decision | Why, and what it costs |
| --- | --- | --- |
| Start | `npm start`: server on port 2253 (B-A-K-E on a phone keypad), bound to `127.0.0.1` only; requests with another `Host` header get 403 | One command for students; nothing on the network can reach it |
| Providers | `LLM_PROVIDER` picks the answering provider: `gemini` (default), `claude`, `ollama`, `openai`, `grok`, or `anthropic` (the Claude API (application programming interface)). `EMBED_PROVIDER` picks the one that makes vectors (default: the same, except `claude` and `grok` use `gemini`, and `anthropic` requires it to be set). Only the answer model is chosen at first launch; embeddings are unchanged | Gemini needs one free key and no download; Ollama is free, offline and private but needs a model download. Each provider uses its company's standard key name (`GEMINI_API_KEY`, `OPENAI_API_KEY`, `XAI_API_KEY`, `ANTHROPIC_API_KEY`); `claude` and `ollama` need no key |
| Models | Gemini: `gemini-embedding-001` and `gemini-3.5-flash-lite`. OpenAI: `text-embedding-3-small` and `gpt-6-luna`. Claude (Claude Code): `claude-opus-5-5`. Grok: `grok-4.7`. Anthropic API: `claude-haiku-5-5`. Ollama: `nomic-embed-text` and `llama3.2`. `LLM_MODEL` overrides the answering model and `LLM_EMBED_MODEL` the embedding model | Names live in each provider file, so one change point per company |
| Vectors | 768 numbers per chunk with every provider; Gemini and OpenAI are asked for 768, `nomic-embed-text` makes 768 | One table layout whatever the provider. Gemini marks text as `RETRIEVAL_DOCUMENT` or `RETRIEVAL_QUERY`; Ollama adds the prefix `search_document: ` or `search_query: ` |
| Switching embed model | `store.ts` compares the provider and model that built the table with the current ones and stops with "Re-run: npm run ingest" | Vectors from two models cannot be compared; a clear message beats silent wrong answers |
| Answers | Temperature 0 where the provider takes one (the Claude Code provider has no such setting) | As repeatable as possible |
| First launch | `npm start` with `LLM_PROVIDER` empty and a terminal on standard input asks once (`1) Gemini (default) 2) Claude 3) Ollama 4) OpenAI 5) Grok`; Enter is Gemini) and writes the answer to `.env`. With no terminal it never asks and uses Gemini | A student gets a working choice without editing files; tests and CI (continuous integration) never block on a question |
| Claude provider | Runs `claude -p --output-format json --tools "" --model claude-opus-5-5` with the prompt on standard input, in a temporary folder, with `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` removed from the child's environment. Missing or signed-out `claude` gives one plain line naming the other choices | Uses the user's Claude subscription, never per-token API billing. No tools, so the answer can only come from the prompt. Costs a process start per question (a few seconds) |
| Grok provider | xAI's OpenAI-compatible `POST /v1/chat/completions`, key `XAI_API_KEY`, model `grok-4.7` (docs.grok.com, checked 2026-12-18) | Same request shape as the other cloud choices |
| Retrieval | Top 3 chunks by cosine similarity, no minimum score | Simple; the prompt tells the model to refuse when the passages do not hold the answer (the refusal sentence is exact, so the code can tell a refusal and then returns no sources) |
| Sources | `POST /api/ask` returns `{ answer, sources: [{ id, source, score, url }] }`; each `url` is `/api/passage?id=...`, so the chat page can link a source to the passage text (`GET /api/passage?id=` returns `{ id, source, text }`) | The student can check the answer against the evidence |
| Server routes | `GET /`, `GET /api/health` (`{ "status": "ok" }`), `GET /api/passage`, `POST /api/ask` | Health route came from factory issue 50 |
| Input checks | Body at most 10,000 bytes (else 413); `Content-Type: application/json` (JSON, JavaScript Object Notation) or 415; question a non-empty string of at most 500 characters; wrong method 405; errors the user can act on come as `AppError`, everything else is "Something went wrong" | The server is the trust boundary |
| Settings | Environment variables only (`.env.example` lists each with its default); `.env` is never committed | No secrets in code |
| Dependencies | Few: LanceDB, five OpenTelemetry packages (`api`, `sdk-trace`, `context-async-hooks`, `resources`, `exporter-trace-otlp-http`); development tools only: Biome, TypeScript, Vitest, Playwright, and for the factory Ajv, Zod and `yaml` | A new runtime dependency needs a stated reason in its pull request |
| TypeScript | Node runs `.ts` directly (type stripping): import with `.ts`, `import type`, no `enum`, `namespace` or constructor parameter properties | No build step in development; `npm run build` (`tsc`) is only for `npm start` |

## 4. Tests

- `npm run test:unit` (Vitest) is fast and offline. It uses fake HTTP servers (`test/helpers/fakeGemini.ts`, `fakeOllama.ts`, and fakes for OpenAI and Anthropic; `fakeClaudeApp.ts` is a fake `claude` command put first on `PATH`; the Grok tests reuse the fake OpenAI server), so it needs no key and costs nothing. Forks can run it.
- `npm run test:browser` (Playwright, Chromium) drives the real chat page; it uses real Gemini when `GEMINI_API_KEY` is set, else the fake. `npm test` runs both and builds a screenshot gallery. Pull request checks (`.github/workflows/ci.yml`) run it on Ubuntu, Windows and macOS and post the screenshots in a comment on same-repository pull requests; `ci-full.yml` runs the same cross-platform suite by hand with `GEMINI_API_KEY`.
- `test/acceptance/` holds tests written by the factory, one per ticket, and is locked against later edits.
- Never print, log, screenshot or commit a key. A test in `test/factory-gates.test.ts` checks that the factory's check environment hides every key; a new key name must be added there.

## 5. Not built yet

See [`../backlog.md`](../backlog.md).
