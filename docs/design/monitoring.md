# Design: monitoring and observability

Two things are watched: the **app** (each question, its retrieval, its model calls) and the **factory** (each ticket run, its stages, checks and tokens). Both use OpenTelemetry (OTel), an open standard for traces. A **trace** is the record of one request; it is made of **spans**, one per step, nested like a tree.

## What the app records

`src/telemetry.ts` holds `startTelemetry` (reads the settings), `initTelemetry`, `withSpan` and `setContent`. Only `src/llm.ts`, `src/answer.ts`, `src/ask.ts`, `src/ingest.ts` and `src/server.ts` create spans, with manual spans (no auto-instrumentation).

```text
POST /api/ask   (or "ask" for the command line)
├── embeddings <embedding model>
├── retrieval
├── prompt.build
└── text_completion <chat model>

GET /api/passage

ingest
├── embeddings <embedding model>   (one per file)
└── lancedb.write
```

Attributes follow the OTel generative-AI (artificial intelligence) conventions where they exist: `gen_ai.operation.name`, `gen_ai.provider.name`, `gen_ai.request.model` and token counts. The embeddings span records the embed provider and the `text_completion` span the answer provider (both default to Gemini, and they can differ — for example, Claude Code or Anthropic answering with Gemini embeddings). Other attributes: the root span has `http.request.method`, `http.route`, `http.response.status_code`, `rag.answer.refused`, `rag.sources.count`; `retrieval` has the ids and scores of the passages; `ingest` has `rag.files` and `rag.chunks`; Ollama calls add `rag.ollama.load_ms` (time to load the model). A failure sets the span status to error and records the exception.

## What is never recorded

Vectors, keys, headers, IP (Internet Protocol) addresses, environment variables and chunk text as separate attributes. The question, the prompt and the answer are recorded only when `TRACE_CONTENT=true` (code default `false`; `.env.example` sets `true` for learning), through `setContent` only, as `langfuse.observation.input` and `langfuse.observation.output`, capped at 4,000 characters. The prompt contains the retrieved passages, so turning content on records them too. The factory does the same for its prompts (`setContent`).

## Where traces go

Chosen by environment variables (all listed in `.env.example`):

| Setting | Effect |
| --- | --- |
| `OTEL_TRACES_EXPORTER` | `none` (code default, silent) or `console` (every span printed as JSON (JavaScript Object Notation)) |
| `OTEL_SERVICE_NAME` | `moonbeam-bakery-assistant` for the app; the factory uses `moonbeam-software-factory` |
| `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` | Together (both needed) they also send traces to Langfuse in the United States region (`LANGFUSE_BASE_URL`, default `https://us.cloud.langfuse.com`) |
| `OTEL_EXPORTER_OTLP_ENDPOINT` and `OTEL_EXPORTER_OTLP_HEADERS` | Send traces to any OTLP (OpenTelemetry Protocol) over HTTP (HyperText Transfer Protocol) endpoint, for example Grafana Cloud. Can be on together with Langfuse |

**Why plain OTLP for Langfuse, not the Langfuse package.** `@langfuse/otel` needs OpenTelemetry 2.x, which cannot be installed beside this app's 3.x (`npm` stops with an `ERESOLVE` error), and it drops spans that are not generative-AI by default. Langfuse accepts plain OTLP at `<base>/api/public/otel/v1/traces`, so we send the same headers its package does (`Authorization: Basic base64(public:secret)` and `x-langfuse-ingestion-version: 4`). No package is added. Facts checked against the Langfuse documentation on 2026-12-12; recheck them if the export stops working.

## Token usage log

`recordUsage` in `src/usage.ts`, called only from `src/llm.ts`, appends one line per model call to `data/usage.jsonl` (time, provider, model, embed or generate, input and output tokens, which command made it). Tokens a provider did not report are stored as `null`, never guessed. It never throws. The first append in each process first drops lines older than 90 days (`USAGE_KEEP_DAYS`), through a temporary file renamed over the log. `npm run usage [-- --days N]` (`src/show-usage.ts`) prints today and the last 28 days per model. It counts only this app's calls on this computer; the factory's tokens are separate.

## What the factory records

`factory-runtime/run.ts` starts one trace per ticket run, `factory.run` (session id `issue-N`). Under it: a `factory.stage` span per stage and attempt, an `invoke_agent <harness>` span (`invoke_agent claude-code` or `invoke_agent ollama`, with `gen_ai.request.model`), a `factory.check` span for each check and a `factory.gate` span for each `npm run verify` step. `factory-runtime/events.ts` appends the same facts to `events.jsonl` in `.factory/runs/issue-N/` and adds them as span events. The agent log (`agent-log.ts`, every turn, with anything shaped like a key replaced by `[redacted]`) is saved beside it. The workflow uploads the folder as the artifact `factory-issue-N`. Checks run with a scrubbed environment. Spans use the same no-secrets rule as the app. The factory's spans go only to the console (`OTEL_TRACES_EXPORTER=console`, else off); sending them to Langfuse is open work (F4 in the backlog).

The issue comment is built from these facts by `report.ts`, including the table of time and tokens per stage ([`../factory-guide.md`](../factory-guide.md) section 5).

## Tests

`test/telemetry.test.ts` uses an injected in-memory exporter: the span tree and one trace id; retrieval ids equal the sources returned; the generative-AI attributes; the content switch; no vectors or chunk text; error status when a provider fails; no recording when the exporter is `none`; ingest spans. `test/otlp.test.ts` covers the endpoint settings, `test/langfuse.test.ts` covers Langfuse export and `test/usage.test.ts` covers the usage log. CI (continuous integration) uses exporter `none`, and the `gitleaks` job in `ci.yml` scans for committed secrets.

## Not built

These and the factory items are in [`../backlog.md`](../backlog.md): a readable terminal tree for the console output (T2), an `x-trace-id` response header (T3), thumbs up and down scores sent to Langfuse (T4), Sentry for errors (T5) and Grafana metrics (T6).
