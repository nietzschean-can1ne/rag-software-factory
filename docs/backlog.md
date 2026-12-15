# Backlog: every planned feature, in one place

This is the **owner's menu**. It lists every future feature for the Moonbeam Bakery Assistant and its monitoring, so the owner can pick which ones to turn into factory tickets. None of the features below is built yet, and nothing here is a promise: it only gathers what the design documents already planned.

Where the ideas come from:

- App and search features: the section "Future tickets for the factory" in [`docs/design/rag-app.md`](design/rag-app.md).
- Monitoring features: the section "Later tickets" in [`docs/design/monitoring.md`](design/monitoring.md) (items T1 to T6).
- The factory's own roadmap (milestones M2 to M7, Docker isolation, sending factory traces to Langfuse) is **not repeated here**. It is in section 7 of [`docs/design/factory.md`](design/factory.md).

The factory that builds these tickets today is the milestone 1 factory; it is being rebuilt on the Open Factory Spec (see [`docs/design/open-factory.md`](design/open-factory.md)). Tickets are written the same way for both.

Abbreviations are spelled out the first time they appear in this file. For the words used in the design documents, see the glossary in [`docs/design/README.md`](design/README.md).

## How to read the tables

| Column | Meaning |
| --- | --- |
| **ID** | A short label so the suggested order below can point at a feature. |
| **What you would see** | One sentence, from the point of view of a customer, a student or the owner. |
| **Size** | **Small**: one file or two, about an hour. **Medium**: several files and several new tests. **Large**: many files, a design decision, or a new kind of data. These are rough guesses made by reading `src/`, not measurements. |
| **Files it likely touches** | Names from the map in `AGENTS.md`. `public/index.html` is the chat page (an HTML, HyperText Markup Language, file). |
| **New dependency?** | Whether it probably needs a new package (a library from the internet). Adding one needs a stated reason in the pull request. |
| **Factory fit** | Whether milestone 1 of the factory can build it alone. See the next section. |
| **Acceptance test idea** | One line. The owner writes the real test; it must fail today and pass when the feature is done. |

### What "factory fit" means

The factory in milestone 1 follows strict rules (see [`docs/design/factory.md`](design/factory.md) and section 11 of the [README](../README.md)):

- It may edit only `src/**` and add **new** test files under `test/`.
- It may **not** edit `package.json` or the lockfile, so it cannot add a dependency.
- It may **not** edit `public/` (the chat page), `bakery-docs/`, `docs/`, `.env.example` or `.github/`.
- Tests must run offline, using the fake Gemini server (`test/helpers/fakeGemini.ts`; `fakeOllama.ts` only for Ollama-specific tests).

So each feature gets one of these labels:

- **Fits**: only `src/**` and new tests; no new dependency.
- **Partly**: most of the work fits, but a piece needs a human (for example the chat page, a new setting documented in `.env.example`, or a design decision). The owner either does that piece by hand or splits the ticket.
- **Needs a dependency**: a human must add the package first (or a later factory milestone must allow it).
- **Not yet**: depends on something outside the factory's reach (a hosted account, a secret key, a decision).

A pull request can still be made by a person for anything marked "Partly" or "Needs a dependency"; the label only says whether the factory can do it on its own today.

## App features

What a customer sees on the chat page. Most of these change `public/index.html`, which the factory cannot edit in milestone 1, so they are **Partly**.

| ID | Feature | What you would see | Size | Files it likely touches | New dependency? | Factory fit | Acceptance test idea |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A1 | Clickable sources | Each source under an answer is a link that opens the document passage it came from. | Medium | `src/server.ts` (a route that serves a document or passage), `src/prompt.ts`, `public/index.html` | No | Partly (the page is outside the factory's reach) | Ask a question, then request the source's address from the server and check that it returns the right passage text. |
| A2 | Streaming answers | The answer appears word by word instead of all at once. | Large | `src/llm.ts` (ask the model for a stream), `src/answer.ts`, `src/server.ts` (send pieces as they arrive), `public/index.html` | No | Partly (the page; also the "single path for answering" rule in `AGENTS.md` must be kept) | Ask the server for a streamed answer with the fake Gemini server and check that several pieces arrive and join into the full answer. |
| A3 | Chat history | The page remembers earlier questions in the conversation, and a follow-up such as "and on Sunday?" makes sense. | Large | `src/answer.ts`, `src/prompt.ts`, `src/server.ts`, `src/types.ts`, `public/index.html` | No | Partly (the page; also needs a design decision: how much history, and does it change what is searched?) | Send two questions with history; check that the fake Gemini received the earlier question inside the second prompt. |
| A4 | PDF (Portable Document Format) upload | A person uploads a PDF on the page and can then ask questions about it. | Large | `src/server.ts` (accept an uploaded file), `src/ingest.ts`, `src/store.ts`, `public/index.html`; builds on D1 | Yes (a PDF-reading library, see D1) | Needs a dependency (and the page) | Post a small PDF to the server and check that a question about its text finds a passage from it. |
| A5 | Allergen filter | A customer picks an allergen (for example nuts) and answers never recommend items that contain it. | Medium | `src/answer.ts`, `src/prompt.ts`, `src/store.ts`, possibly `src/ingest.ts` and `bakery-docs/menu.md` (to mark allergens), `public/index.html` | No | Partly (the page, and the menu document would need allergen facts; a decision is needed on how allergens are marked) | Ask for a snack with "nuts" excluded and check that no retrieved passage mentioning nuts reaches the prompt. |
| A6 | Documents-only on/off switch | Under the question box are two radio buttons (choices where only one can be on): "Bakery documents only" (the default, how the app behaves today) and "General chat". In general chat a customer can ask something that is not in the bakery documents, such as "What LLM (large language model) are you?", and get a true answer that names the provider and model they are talking to, instead of the refusal sentence. In general chat no sources are shown. **Behaviour:** the choice is sent with each question, for example a `mode` field in `POST /api/ask` that accepts only `documents` or `general` and defaults to `documents` when missing; any other value gets a 400 (HTTP, HyperText Transfer Protocol, error "bad request"). In `documents` mode nothing changes. In `general` mode `buildPrompt` leaves out the "Answer using ONLY the CONTEXT" rule and the instruction to reply with the refusal sentence, and instead tells the model which provider and model it is; both names are filled in from the settings (`loadSettings()`), never hard-coded. Sources are shown only in `documents` mode. The trace records the mode (a non-secret attribute on the answer span). `answerQuestion` stays the single path for answering. **Plain-language ticket text:** "Add two choices under the question box on the chat page: 'Bakery documents only' (selected at first) and 'General chat'. In General chat the assistant may answer questions that are not about the bakery, and if someone asks what AI (artificial intelligence) it is, it tells them the real provider and model it is using. Do not show sources in General chat. Keep the current behaviour for 'Bakery documents only'." | Medium | `public/index.html` (the two radio buttons, send `mode`, hide sources), `src/server.ts` (validate `mode`), `src/prompt.ts` (second prompt wording), `src/answer.ts` (pass the mode, skip search in general mode, record it in the trace), `src/types.ts`, new tests | No | Partly (the page is outside the factory's reach) | With the fake Gemini server: (1) with no `mode`, an off-topic question still gets the refusal sentence and the prompt still holds the ONLY-the-context rule; (2) with `mode` `general`, the prompt the fake received contains the configured provider and model names and no ONLY-the-context rule, and the reply has no sources; (3) `mode` `banana` returns 400 and the fake receives no call. |

> **Safety note.** An allergen filter is a promise about people's health. Whatever the owner decides, it must fail safe (when unsure, say "ask the staff") and must not claim certainty the documents do not give.

## Search and answer quality

These change how the app finds passages and checks the answer. Most live in `src/answer.ts`, `src/store.ts` and `src/prompt.ts`, which the factory can edit.

| ID | Feature | What you would see | Size | Files it likely touches | New dependency? | Factory fit | Acceptance test idea |
| --- | --- | --- | --- | --- | --- | --- | --- |
| S1 | Minimum-score cut-off | Passages that match the question only weakly are dropped, so unrelated questions get "I don't know" instead of a confused answer. | Small | `src/config.ts` (a constant), `src/answer.ts` | No | Fits | With a question the fake Gemini embeds far from every passage, check that the answer is the refusal sentence and the model was not called. |
| S2 | Approximate-nearest-neighbour index | The same answers, found faster when the library has thousands of passages (today every passage is compared). | Medium | `src/store.ts` (build an index when writing, use it when searching), `src/ingest.ts` | Probably no (LanceDB, already installed, can build indexes) | Fits | After ingest, check that the table has an index and that the top three passages for a known question are unchanged. |
| S3 | Hybrid keyword search with BM25 (Best Match 25) | A question with an exact word, such as "stardust42" or a product name, finds the right passage even when its meaning is not close. | Large | `src/store.ts`, `src/answer.ts`, `src/ingest.ts`, a new `src/keyword.ts` | Probably no (write BM25 by hand in TypeScript, or use LanceDB's full-text search) | Fits | Ask for the Wi-Fi password by its exact word; check the right passage is in the top three even when vector search alone would rank it lower. |
| S4 | Re-ranking | The top passages are re-ordered by a second, more careful check before the answer is written. | Large | `src/answer.ts`, `src/llm.ts`, a new `src/rerank.ts`, `src/config.ts` | Probably no (use the existing chat model as the judge) | Fits (more model calls, so tests need extra fake replies) | With a fake judge that prefers a lower-ranked passage, check that it moves to position 1 in the prompt. |
| S5 | Recursive and Markdown-aware chunking | Passages are cut at headings and paragraphs instead of every 500 characters, so a menu item is never split in half. | Medium | `src/chunk.ts`, `src/ingest.ts` | No | Fits (existing chunk tests must keep passing, or the ticket must say which behaviour is replaced) | Feed a document with two headings and check that no chunk crosses a heading. |
| S6 | Inline citation validation | If the answer cites `[5]` but only three passages were given, the app notices and drops or flags the bad citation. | Small | `src/answer.ts`, `src/prompt.ts` | No | Fits | With a fake model answering "See [5]", check that the bad citation is not shown as a source. |

## Documents and ingest

How the app reads the bakery's documents (`src/ingest.ts`). All of these can be built by the factory except those needing a new library.

| ID | Feature | What you would see | Size | Files it likely touches | New dependency? | Factory fit | Acceptance test idea |
| --- | --- | --- | --- | --- | --- | --- | --- |
| D1 | PDF ingestion | PDF files placed in `bakery-docs/` are read and searched like the `.md` and `.txt` files. | Medium | `src/ingest.ts` (`listDocFiles` only accepts `.md` and `.txt` today), a new `src/pdf.ts` | **Yes** (a library that extracts text from a PDF) | Needs a dependency | Put a tiny PDF in a temporary folder, run ingest, and check that its text appears as chunks. |
| D2 | Documents in subfolders | Files in folders such as `bakery-docs/seasonal/` are found too, and their names show the folder (for example `seasonal/menu.md#0`). | Small | `src/ingest.ts` (`listDocFiles` reads one folder level today); chunk ids already allow forward slashes | No | Fits | Create a nested folder in a temporary directory, ingest, and check the nested file's chunk id contains the folder name. |
| D3 | Incremental re-ingest by content hash | Re-running ingest only re-embeds documents whose text changed, so it is quick after a small edit. | Large | `src/ingest.ts`, `src/store.ts` (today the whole table is overwritten), a place to remember each file's hash | No (Node has a built-in hashing module) | Fits (but a design decision is needed: where hashes are stored) | Ingest twice without changes and check the fake Gemini received no embedding requests the second time; change one file and check only it is re-embedded. |

## Command-line options

Options for `npm run ask`, one ticket each (`src/ask.ts`, plus whichever file owns the behaviour). Today `ask` takes only the question. **Note:** `answerQuestion` must stay the single path for answering, so each option is passed into it rather than copied into `ask.ts`.

| ID | Feature | What you would see | Size | Files it likely touches | New dependency? | Factory fit | Acceptance test idea |
| --- | --- | --- | --- | --- | --- | --- | --- |
| C1 | `--top-k` | Choose how many passages are fetched (today always 3). | Small | `src/ask.ts`, `src/answer.ts`, `src/config.ts` | No (Node's built-in `util.parseArgs`) | Fits | Run `ask --top-k 5` and check the fake Gemini prompt holds five numbered passages. |
| C2 | `--min-score` | Choose the weakest match score to accept. Builds on S1. | Small | `src/ask.ts`, `src/answer.ts` | No | Fits (do S1 first) | Run with a very high `--min-score` and check the output is the refusal sentence. |
| C3 | `--model` | Choose which chat model answers. | Small | `src/ask.ts`, `src/llm.ts`, `src/answer.ts` | No | Fits | Run `ask --model other` and check the fake Gemini received that model name. |
| C4 | `--filter` | Limit the search to some documents (for example only `menu.md`). The exact meaning needs an owner decision. | Medium | `src/ask.ts`, `src/answer.ts`, `src/store.ts` | No | Fits once the meaning is decided | Run with a filter naming one document and check every source printed comes from it. |
| C5 | `--show-context` | Print the passages that were given to the model, so students can see what it read. | Small | `src/ask.ts`, `src/answer.ts` (return the passages) | No | Fits | Run with the option and check the printed passages equal the ones in the fake Gemini prompt. |
| C6 | `--json` | Print the answer and sources as JSON (JavaScript Object Notation) so other programs can use them. | Small | `src/ask.ts` | No | Fits | Run with the option and check the output parses and has `answer` and `sources`. |
| C7 | `--stream` | Print the answer as it is written. Builds on A2. | Medium | `src/ask.ts`, `src/llm.ts`, `src/answer.ts` | No | Fits (do A2's `src/llm.ts` part first) | Run with the option against a fake streaming Gemini and check output arrives in pieces. |

## Monitoring

From [`docs/design/monitoring.md`](design/monitoring.md), "Later tickets". Stage 1 (spans printed to the terminal) already works; these are the later stages. The monitoring code is `src/telemetry.ts`. Never put vectors, keys or headers in spans (a rule in `AGENTS.md`).

| ID | Feature | What you would see | Size | Files it likely touches | New dependency? | Factory fit | Acceptance test idea |
| --- | --- | --- | --- | --- | --- | --- | --- |
| T1 | Langfuse export | Every question appears as a trace in the Langfuse website, with its steps and timings. | Medium | `src/telemetry.ts`, `src/config.ts` | **Yes** (an exporter for OTLP, the OpenTelemetry Protocol) | Needs a dependency (and new keys in `.env.example`; the design says use the United States region) | Start a fake OTLP receiver in the test, ask a question, and check it received one trace with no key or vector in it. |
| T2 | Pretty terminal tree | The console trace prints as an indented tree with timings instead of raw lines. | Small | `src/telemetry.ts` | No | Fits | Capture the output for one question and check the child steps are indented under their parent. |
| T3 | `x-trace-id` response header | The server's reply carries the trace's id, so a slow answer can be found in the trace later. | Small | `src/server.ts`, `src/telemetry.ts` | No | Fits | Call `/api/ask` and check the header exists and equals the trace id recorded by the test exporter. |
| T4 | Thumbs up and down scores | A customer rates an answer, and the rating is attached to its Langfuse trace. | Large | `src/server.ts` (a new route), `src/telemetry.ts`, `public/index.html`; needs T1 and T3 | Probably (depends on how scores are sent) | Not yet (needs T1, T3 and the page) | Post a rating with a trace id to a fake Langfuse receiver and check the score arrives. |
| T5 | Sentry for errors (hosted) | Unexpected errors in the server are reported to Sentry. | Medium | `src/server.ts`, `src/start.ts`, `src/config.ts` | **Yes** (the Sentry library) | Not yet (needs a Sentry account, a secret key and a dependency) | With a fake Sentry receiver, force a server error and check one report arrives with no question text in it. |
| T6 | Grafana metrics (hosted) | A Grafana dashboard shows how many questions were asked and how fast. | Large | `src/telemetry.ts`, `src/server.ts`, `src/config.ts` | **Yes** (a metrics exporter) | Not yet (needs a Grafana account, a secret key and a dependency) | With a fake receiver, ask three questions and check a counter of three arrives. |

## Later projects

Not tickets: whole projects that come after the features above.

| ID | Project | What you would see | Size | Notes |
| --- | --- | --- | --- | --- |
| L1 | Public hosting | The assistant on the real internet, so anyone can open a link and chat. | Large | The design plan is the Gemini default plus a free host, then Sentry (T5) and Grafana (T6) for monitoring. It touches deployment, secrets, cost limits and abuse protection, none of which the factory handles today. It also reverses the "runs entirely on your computer, offline" principle of version zero, so it deserves its own design document first. |

## Suggested order

Rule: **small, easy to verify, no new dependency, and fits the factory first.** Each later item either needs more design or builds on an earlier one.

1. **S1 Minimum-score cut-off.** Smallest change that visibly improves answers (unrelated questions get a clean refusal), and the test is simple: a far-away question must produce the refusal.
2. **C1 `--top-k`.** Introduces option parsing in `ask.ts` with Node's built-in tools, so it makes C2, C3, C5 and C6 easier. Easy to check by counting passages in the prompt.
3. **C6 `--json`.** A tiny change whose output is easy to test by parsing it, and it makes later features easier to test.
4. **D2 Documents in subfolders.** One function (`listDocFiles`) changes, and a temporary folder gives a clear pass or fail.
5. **T3 `x-trace-id` header.** Small, no dependency, and the test can read a header straight from the server. T4 needs it.
6. **C2 `--min-score`.** Right after S1 and C1: the cut-off already exists, this only exposes it.
7. **C5 `--show-context`.** Helps students see why an answer was given; mostly returning data `answerQuestion` already has.
8. **C3 `--model`.** Same pattern as C1; checked by reading the model name the fake Gemini received.
9. **S6 Inline citation validation.** Small, pure logic on the answer text, and it directly removes a way the app could mislead a customer.
10. **T2 Pretty terminal tree.** Small and self-contained; helps students read traces before the hosted tools arrive.
11. **S5 Markdown-aware chunking.** Medium; fixes the real "blurry chunk" problem described in the README, but existing chunk tests need care.
12. **S2 Approximate-nearest-neighbour index.** Medium; no visible change on 12 passages, so do it when the library grows.
13. **C4 `--filter`.** Needs the owner to say what "filter" means first.
14. **A6 Documents-only on/off switch.** Medium; the prompt, server and trace parts are plain `src/**` work, but the radio buttons live in `public/index.html`, so a person edits the page. It also settles a real student question ("which model am I talking to?").
15. **A1 Clickable sources, then A2 Streaming, then C7 `--stream`.** Valuable to customers but need the chat page, which a person must edit; A2 is large.
16. **S3 Hybrid BM25 search, S4 Re-ranking, D3 Incremental re-ingest.** Large and each needs a design choice.
17. **A3 Chat history, A5 Allergen filter.** Large or needing a decision (history rules, health safety).
18. **D1 PDF ingestion, then A4 PDF upload.** Blocked until a human adds a PDF library.
19. **T1 Langfuse, then T4 Thumbs scores, T5 Sentry, T6 Grafana, then L1 Public hosting.** Each needs accounts, keys or dependencies, so they come last and are done with the owner's hands on the keys.

### Suggested top five to turn into tickets first

1. S1 Minimum-score cut-off
2. C1 `--top-k`
3. C6 `--json`
4. D2 Documents in subfolders
5. T3 `x-trace-id` response header

## Keeping this file current

When a feature becomes a ticket, add its issue number next to its ID. When it is built, delete its row (the git history keeps it) and update the README and the design documents if behaviour changed. If a design document gains a new "future ticket", add it here too.
