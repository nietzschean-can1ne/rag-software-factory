# Design: monitoring and observability

Status: approved; stage 1 (terminal tracing) is built in version zero. Facts were checked on 2026-12-12; items marked (verify) may have changed.

## Facts behind the decisions

- Langfuse Cloud Hobby: 50,000 units a month (a unit is a trace, an observation or a score), 30 days of data, 2 users, no card. About 6 units per app question and about 30 per three-attempt factory run. Regions: EU, **US**, Japan.
- Self-hosting Langfuse needs Docker and six services (about 15.5 GiB of RAM at minimum): too heavy for student laptops.
- `@langfuse/otel` 6.2.0 (the current Langfuse TypeScript SDK package) needs OpenTelemetry 2.x (`@opentelemetry/core` for API below 1.10), which cannot be installed beside this app's OpenTelemetry 3.x and API 1.10 (`npm` stops with an `ERESOLVE` error), and it drops non-GenAI spans by default, so we do not use it. Langfuse accepts plain OTLP (OpenTelemetry Protocol) over HTTP at `<base>/api/public/otel/v1/traces`; we send the same `Authorization: Basic base64(public:secret)` and `x-langfuse-ingestion-version: 4` headers the SDK itself sends (read from its source), so no project id is needed. Verified against langfuse.com/integrations/native/opentelemetry, `/docs/observability/sdk/overview` and `/integrations/native/opentelemetry/migration-to-v4`.
- OpenTelemetry JavaScript 3.x needs Node 22.15 or later. `@opentelemetry/sdk-trace` replaces `sdk-trace-base` and `sdk-trace-node`, and no longer reads `OTEL_*` variables, so our code reads them. We avoid `sdk-node` (about 25 packages) and auto-instrumentation.
- The GenAI semantic conventions are still in Development status. Operation names: `embeddings`, `retrieval`, `text_completion`, `chat`. Providers in the convention: `ollama`, `gcp.gemini`; our code sets `gen_ai.provider.name` to the provider setting, `gemini` (default) or `ollama`. Content attributes are opt-in.
- Grafana Cloud free: 50 GB of logs and traces, 10k metric series, 14 days of retention (verify). Sentry Developer: 1 user, about 5k errors a month; use it for errors only.

## Decisions

- Manual OpenTelemetry 3.x spans. Stage 1 packages: `@opentelemetry/api`, `@opentelemetry/sdk-trace`, `@opentelemetry/context-async-hooks`. Stage 2 adds `@opentelemetry/exporter-trace-otlp-http`. No Langfuse package.
- **Stage 1 (built):** `src/telemetry.ts` with `initTelemetry`, `withSpan` and `setContent`; a console exporter; tests with an in-memory exporter.
- **Stage 2 (T1, built):** `startTelemetry(settings)` in `src/telemetry.ts` adds a batching span processor with `@opentelemetry/exporter-trace-otlp-http` (0.302.0) beside the console exporter when both `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` are set. `ask`, `ingest` and `start` flush on exit (`start` on Ctrl+C or SIGTERM). Langfuse v4 has no separate trace input and output, so they sit on the root span as `langfuse.observation.input` and `.output` (question only; answer text and source ids as JSON), with `langfuse.trace.name` `bakery-question` or `bakery-ingest`. Retrieval is typed `retriever`, the model call `generation` (model, provider, token usage), embeddings `embedding`. Tests: `test/langfuse.test.ts` with a fake Langfuse server.
- `OTEL_TRACES_EXPORTER` is `none` (the code default, which keeps stdout and the tests clean) or `console` (set in `.env.example`).
- Region: United States. `LANGFUSE_BASE_URL=https://us.cloud.langfuse.com`.

## App span tree

```text
POST /api/ask   (or "ask" for the command line)
├── embeddings <embedding model>
├── retrieval
├── prompt.build
└── text_completion <chat model>

ingest
├── embeddings <embedding model>   (one per file)
└── lancedb.write
```

`<embedding model>` is the model of the embed provider (`EMBED_PROVIDER`) and `<chat model>` of the answer provider (`LLM_PROVIDER`); the two spans record their own `gen_ai.provider.name` (`anthropic` can only appear on `text_completion`). Names with Gemini: `gemini-embedding-001` and `gemini-3.5-flash-lite` with Gemini (the default), `nomic-embed-text` and `llama3.2` with Ollama.

| Span | Attributes |
| --- | --- |
| root | `http.request.method`, `http.route`, `http.response.status_code`, `rag.answer.refused`, `rag.sources.count` |
| `embeddings` | `gen_ai.operation.name`, `gen_ai.provider.name` (`gemini`, `openai` or `ollama`: the embed provider), `gen_ai.request.model`, `rag.embed.inputs` |
| `retrieval` | `gen_ai.operation.name=retrieval`, `rag.retrieval.top_k`, `rag.retrieval.results` (ids and scores as a JSON string), `rag.retrieval.top_score` |
| `text_completion` | `gen_ai.request.model`, `gen_ai.request.temperature`, `gen_ai.usage.input_tokens`, `gen_ai.usage.output_tokens`, `gen_ai.response.finish_reasons`, `rag.ollama.load_ms` (**Ollama only**: model load time, absent with Gemini) |
| `ingest` | `rag.files`, `rag.chunks`; `lancedb.write` has `rag.chunks` |

Failures set the span status to error and record the exception.

## What is never recorded

Vectors, keys, headers, IP addresses, environment variables and chunk text as separate attributes. The question, the prompt and the answer are recorded only when `TRACE_CONTENT=true` (code default `false`; `.env.example` sets `true` because the owner wants maximum logging for learning), as `langfuse.observation.input` and `langfuse.observation.output`, capped at 4,000 characters. Note that the prompt includes the retrieved passages, so enabling content records them.

## Tests (`test/telemetry.test.ts`)

An injected in-memory exporter checks: the span tree and a single trace id; retrieval ids equal the sources returned; GenAI attributes; the content switch (off by default, on when enabled); no vectors or chunk text; error status when Gemini or Ollama fails; no recording when the exporter is `none`; ingest spans.

## Later tickets

- ~~T1 Langfuse export~~ (done, see Stage 2)
- T2 pretty terminal tree for the console output
- T3 `x-trace-id` response header
- T4 thumbs up and down scores sent to Langfuse
- T5 Sentry for errors (hosted)
- T6 Grafana metrics (hosted)

## Factory tracing

The milestone 1 factory already records most of this (`factory/run.ts`, `factory/events.ts`); `factory.publish` is still planned (see `factory.md`; the rebuild in `open-factory.md` reuses the same tracing code). One trace per ticket run (`factory.run`, session id `issue-N`) with children `factory.ticket.parse`, `factory.attempt` (a `chat` span for Gemini plus `factory.edits.apply` with refused-edit events and one `factory.gate` per gate with exit code and first error), and `factory.publish`. `factory/events.ts` keeps `events.jsonl` and also adds span events. Gates run with a scrubbed environment; gitleaks gets custom rules for `sk-lf-` and `pk-lf-` keys; CI uses exporter `none`.
