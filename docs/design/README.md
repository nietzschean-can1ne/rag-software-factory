# Design overview

The entry point to `docs/design/`. It is written for students: each abbreviation is spelled out where it first appears, and a glossary closes the file. Where the code and these documents disagree, the code is right and the document needs fixing.

## What is here

The repository holds two things:

1. **The Moonbeam Bakery Assistant**, a small retrieval-augmented generation (RAG) web app: a customer asks a question, the app finds the best passages in `bakery-docs/` and a model answers from only those, with its sources. Design: [`rag-app.md`](rag-app.md).
2. **The software factory**, a program that turns a plain-language GitHub issue into a tested change and a draft pull request, using Claude Code by default (on your Claude subscription), or a local Ollama model (`qwen2.5-coder:14b`) or a hosted model (Gemini, OpenAI, Grok). Design: [`factory.md`](factory.md) (how it works, checks, extensions, workflows, what it can do today) and [`open-factory.md`](open-factory.md) (the Open Factory Spec and our decisions).

| Document | Read it for |
| --- | --- |
| [`architecture-pipeline.md`](architecture-pipeline.md) | High-level architecture and end-to-end data flow (ingestion, live requests, observability, software factory) |
| [`rag-app.md`](rag-app.md) | App flow, files, decisions, tests |
| [`monitoring.md`](monitoring.md) | Traces (OpenTelemetry, Langfuse), the token log, the factory's event log |
| [`factory.md`](factory.md) | One factory run, stages, workers, checks, extensions, workflows, automatic retry, limits |
| [`open-factory.md`](open-factory.md) | Why the spec, what we support and refuse, decisions OF1 to OF10 |
| [`../factory-guide.md`](../factory-guide.md) | Using the factory: setup, writing a ticket, reading a result, troubleshooting |
| [`../backlog.md`](../backlog.md) | What is still open |
| [`../../README.md`](../../README.md), [`../../AGENTS.md`](../../AGENTS.md) | The concepts for students; the quick map for coding agents |

## Layout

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
```

## Data shapes

**Chunk** (`src/types.ts`): `{ id: "menu.md#2", source: "menu.md", index: 2, text }`. A **scored chunk** adds `score` (cosine similarity). A **source reference** is `{ id, source, score }`.

**The stored row** (LanceDB table `chunks`, `src/store.ts`): the chunk fields plus `vector`, 768 numbers. A file next to the table (`embedder.json`) records which provider and model made the vectors; the app refuses to search it after the embedding model changes until `npm run ingest` is run again.

**`POST /api/ask`** (`src/server.ts`): body `{ "question": "..." }` (JSON (JavaScript Object Notation), at most 500 characters). Answer `{ "answer": "...", "sources": [{ "id", "source", "score", "url" }] }`, where `url` is `/api/passage?id=<id>`. `sources` is empty when the answer is the refusal sentence. Errors are `{ "error": "..." }` with status 400, 403, 404, 405, 413, 415, 500, 502 or 503, the message safe to show.

**Settings** are environment variables only, read by `loadSettings` in `src/config.ts`; `.env.example` lists every one with its default:

| Setting | Meaning |
| --- | --- |
| `LLM_PROVIDER` | `gemini` (default), `claude`, `ollama`, `openai`, `grok` or `anthropic`: who writes answers (asked once on first launch) |
| `EMBED_PROVIDER` | Who makes vectors; defaults to `LLM_PROVIDER`, except `claude` and `grok` default to `gemini`; required with `anthropic` |
| `GEMINI_API_KEY`, `OPENAI_API_KEY`, `XAI_API_KEY`, `ANTHROPIC_API_KEY` | Keys, each sent only to its own company (`claude` and `ollama` need none) |
| `LLM_MODEL`, `LLM_EMBED_MODEL` | Override the default models |
| `GEMINI_BASE_URL`, `OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL`, `XAI_BASE_URL`, `OLLAMA_HOST` | Server addresses; tests point them at fake servers |
| `PORT` (2253), `NO_OPEN`, `DOCS_DIR`, `DB_PATH` | Server and storage |
| `OTEL_TRACES_EXPORTER`, `OTEL_SERVICE_NAME`, `TRACE_CONTENT`, `LANGFUSE_*`, `OTEL_EXPORTER_OTLP_*` | Tracing (including OpenTelemetry Protocol (OTLP)); see [`monitoring.md`](monitoring.md) |
| `FACTORY_AGENT`, `FACTORY_MODEL` | Software factory agent (`claude` default, or `ollama`, `gemini`, `openai`, `grok`) and optional model override for `ollama` and hosted modes; see [`factory.md`](factory.md) |

In addition to `FACTORY_AGENT` and `FACTORY_MODEL`, the factory reads `OLLAMA_HOST` in Ollama mode and `GEMINI_API_KEY`, `OPENAI_API_KEY` or `XAI_API_KEY` in hosted modes; its blueprint defaults live in `factory/factory.yaml`.

**The factory's files** per run, in `.factory/runs/issue-N/`: `events.jsonl` (one JSON line per event: stage started and finished, check passed or failed, and so on), agent logs, `comment.md` (the issue comment), `pull-request.md` (only when the run finished) and `result.json` (the status label). The worktree is `.factory/worktrees/issue-N` on the branch `factory/issue-N`. All are ignored by git.

## Glossary

- **RAG (retrieval-augmented generation):** find relevant passages first, then have a model answer from them.
- **Embedding:** a list of numbers that stands for the meaning of a text; similar texts get similar lists.
- **Chunk:** a 500-character piece of a document (100 characters overlap the next).
- **Cosine similarity:** how close two embeddings are, from -1 to 1.
- **LanceDB:** the small database file that stores the chunks and their vectors.
- **Provider:** a company or program that supplies a model (Gemini, Claude via Claude Code, Ollama, OpenAI, Grok, Anthropic application programming interface (API)).
- **Ollama:** a program that runs models on your own computer.
- **OTel (OpenTelemetry), trace, span:** an open standard for recording what a program did; a trace is one request, a span is one step of it.
- **Factory, stage, worker, check:** see [`factory.md`](factory.md).
- **OFS (Open Factory Spec):** the file format that describes the factory; see [`open-factory.md`](open-factory.md).
- **Token:** a small piece of text, about three quarters of a word, that a model reads or writes.
