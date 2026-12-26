# Moonbeam Bakery Assistant, and the software factory that builds it

A small web app that answers customers' questions about a fictional bakery, **using only the bakery's own documents**, and shows which passage each answer came from. Next to it sits a **software factory**: you write a plain-language GitHub issue, and a program on your own computer turns it into a draft pull request.

It is a teaching project. Every part is small enough to read in one sitting, and this guide explains each idea from zero. You do not need any background in artificial intelligence (AI) or web development.

## Interactive visual explainer

> [!TIP]
> **Explore the whole repository visually:** **[Open the Interactive Visual Explainer](https://nietzschean-can1ne.github.io/rag-software-factory/)**
>
> - **16 interactive, zoomable diagrams** covering both the RAG (retrieval-augmented generation) app and the software factory end to end
> - **Collapsible explanations** so you can skim the big picture first and expand deeper technical details when you want them
> - **Clickable links straight to exact source lines** in this repository for every box, module, route, and factory stage

## Quick start: install and run

You need **Node.js 26 or newer**. LanceDB ships ready-made binaries for Windows, Linux and Apple Silicon Macs, but not for Intel Macs, so use one of those.

First get a free Gemini API (application programming interface) key: open [aistudio.google.com/apikey](https://aistudio.google.com/apikey), sign in with a Google account, choose **Create API key** and copy it. By default, Gemini both makes the number lists (embeddings) used for search and answers questions. The first `npm start` asks which model answers questions: press Enter for **Gemini** (the default), or choose **Claude** (install [Claude Code](https://code.claude.com/docs/en/overview) and run `claude` once to sign in with your Claude subscription), **Ollama**, **OpenAI** or **Grok** (see [section 4](#4-choosing-a-model-gemini-claude-ollama-and-the-others)). Prefer no key at all? Choose Ollama in [section 4](#4-choosing-a-model-gemini-claude-ollama-and-the-others).

Choose how to download the repository from GitHub:

### Option A: Clone with Git (recommended)

#### Windows (PowerShell)

```powershell
winget install OpenJS.NodeJS
winget install Git.Git
# close and reopen PowerShell, then:
node --version          # must print v26 or higher
git clone https://github.com/nietzschean-can1ne/rag-software-factory.git
cd rag-software-factory
npm install
copy .env.example .env  # then paste your key after GEMINI_API_KEY= in .env
npm start
```

#### macOS (Terminal)

```bash
brew install node git
node --version          # must print v26 or higher
git clone https://github.com/nietzschean-can1ne/rag-software-factory.git
cd rag-software-factory
npm install
cp .env.example .env    # then paste your key after GEMINI_API_KEY= in .env
npm start
```

If Homebrew installs an older Node, install [nvm](https://github.com/nvm-sh/nvm) (Node Version Manager) and run `nvm install` in the project folder (it reads `.nvmrc`).

#### Linux (shell)

```bash
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/master/install.sh | bash   # then reopen the terminal
git clone https://github.com/nietzschean-can1ne/rag-software-factory.git
cd rag-software-factory
nvm install             # reads .nvmrc and installs Node 26
npm install
cp .env.example .env    # then paste your key after GEMINI_API_KEY= in .env
npm start
```

### Option B: Download ZIP (compressed archive) from GitHub (no Git needed)

1. Install **Node.js 26 or newer** if you do not have it yet (`winget install OpenJS.NodeJS` on Windows, `brew install node` on macOS, or [nvm](https://github.com/nvm-sh/nvm) (Node Version Manager) on Linux).
2. Click the green **Code** button at the top of this GitHub page, then click **Download ZIP**.
3. Extract the downloaded folder:
   - **Windows:** right-click `rag-software-factory-main.zip` and choose **Extract All**.
   - **macOS:** double-click `rag-software-factory-main.zip`.
   - **Linux:** run `unzip rag-software-factory-main.zip`.
4. Open a terminal inside the extracted `rag-software-factory-main` folder, run `npm install`, copy `.env.example` to `.env`, add your free Gemini API (application programming interface) key after `GEMINI_API_KEY=`, and run `npm start`:
   - **Windows (PowerShell):**
     ```powershell
     cd rag-software-factory-main
     npm install
     copy .env.example .env  # then paste your key after GEMINI_API_KEY= in .env
     npm start
     ```
   - **macOS (Terminal) / Linux (shell):**
     ```bash
     cd rag-software-factory-main
     npm install
     cp .env.example .env    # then paste your key after GEMINI_API_KEY= in .env
     npm start
     ```

Git is only needed if you want to pull updates later or run the software factory.

`.env` is ignored by Git, so your key is never committed. Never share it or paste it into an issue.

### What `npm start` does

1. Builds the TypeScript into `dist/`.
2. On first launch in a terminal (when `LLM_PROVIDER` is empty), asks which model should answer questions and saves your choice in `.env`.
3. Ingests the documents if `data/lancedb/embedder.json` does not exist yet.
4. Starts the server at `http://127.0.0.1:2253` (2253 spells B-A-K-E on a phone keypad).
5. Opens your browser there. It stays quiet if the `CI` (continuous integration) or `NO_OPEN` environment variable is set. Stop with `Ctrl+C`.

### Using it

Try: *How much is a Comet Croissant?*, *What is the Wi-Fi password?*, *Who founded the bakery?*, *What time do you close on Saturday?*, and *Who won the football match?* (the app should say it does not know).

| Command | What it does |
| --- | --- |
| `npm start` | Build, ingest if needed, serve, open the browser |
| `npm run ingest` | Read the documents again (needed after you change `bakery-docs/` or the provider) |
| `npm run ask "question"` | Ask from the terminal, sources printed under the answer |
| `npm run usage` | Tokens this app used today and in the last 28 days, per model (`-- --days 7` changes the window) |
| `npm run verify` | typecheck, lint, test and build in one go |

---

**Contents**

1. [What is RAG?](#1-what-is-rag)
2. [The tools, and why we chose each](#2-the-tools-and-why-we-chose-each)
3. [How the app works, step by step](#3-how-the-app-works-step-by-step)
4. [Choosing a model: Gemini, Claude, Ollama and the others](#4-choosing-a-model-gemini-claude-ollama-and-the-others)
5. [Settings](#5-settings)
6. [Seeing inside: tracing](#6-seeing-inside-tracing)
7. [Tests and checks](#7-tests-and-checks)
8. [The software factory](#8-the-software-factory)
9. [What the factory can and cannot do today](#9-what-the-factory-can-and-cannot-do-today)
10. [Project map](#10-project-map)
11. [Glossary](#11-glossary)

More depth lives in [`docs/design/architecture-pipeline.md`](docs/design/architecture-pipeline.md) (high-level architecture and end-to-end data flow), [`docs/design/README.md`](docs/design/README.md) (decisions and designs), [`docs/factory-guide.md`](docs/factory-guide.md) (the factory step by step) and [`docs/backlog.md`](docs/backlog.md) (planned features). Agents working on the code should read [`AGENTS.md`](AGENTS.md).

---

## 1. What is RAG?

A **large language model (LLM)** is a program that, given text, writes the text most likely to follow. It is fluent, but it does not look facts up. Ask it for a bakery's opening hours and it may invent a confident, wrong answer. That invention is called a **hallucination**.

**Retrieval-augmented generation (RAG)** fixes this in three moves:

1. **Retrieve:** find the passages of our own documents that are most relevant to the question.
2. **Augment:** paste those passages into the prompt, with the rule "answer only from these".
3. **Generate:** the model writes the answer, citing the passages.

The model's knowledge stays general, while the facts come from documents you control. Change a document, ingest again, and the answers change. No model is retrained.

Finding "relevant" passages needs a way to compare meaning, not just words. That is what **embeddings** do:

- An **embedding** is a list of numbers (here 768 of them, called a **vector**) that a special model produces for a piece of text. Texts with similar meaning get vectors that point in similar directions.
- **Cosine similarity** measures how closely two vectors point the same way (1 means identical direction). "When do you close?" and "Opening hours: 7am to 6pm" end up close together even though they share no words.
- A **vector database** stores vectors and answers "which stored vectors are closest to this one?" quickly.

Two more terms you will meet: a **prompt** is the whole text we send the model (our rules, the passages, the question), and **temperature** is a dial for randomness. We set it to 0 where the model accepts it, so the same prompt gives as repeatable an answer as possible.

## 2. The tools, and why we chose each

| Tool | What it does here | Why this one |
| --- | --- | --- |
| **Node.js 26** and **TypeScript** | Runs the app. Node strips the type annotations itself, so `node src/ask.ts` runs TypeScript directly; `tsc` only checks types and builds `dist/` for `npm start` | One language for the app, the tests and the factory. No separate compile step while developing. Version pinned in `.nvmrc` |
| **Node's built-in `http` module** | The web server (`src/server.ts`, under 200 lines) | There is nothing to learn but the real mechanics of a web request. A framework (Express, Fastify) is a sensible later step, not a prerequisite |
| **Plain HTML (HyperText Markup Language) and JavaScript** (`public/index.html`) | The chat page | No build step and no framework |
| **LanceDB** (`@lancedb/lancedb`) | The vector database | It runs inside our own program and keeps its data in one folder (`data/lancedb`). Chroma, Qdrant and Weaviate need a separate server; PostgreSQL with pgvector needs a database server; Pinecone needs an account. For about a dozen chunks a JSON (JavaScript Object Notation) file would also work, but it would teach nothing about real vector databases |
| **Gemini** (default) | Makes the embeddings (`gemini-embedding-001`) and answers questions (`gemini-3.5-flash-lite`) | Free key, nothing to download |
| **Ollama** (optional) | Runs models on your own computer: `nomic-embed-text` for embeddings, `llama3.2` for answers | Offline, private, free, no key. The factory can also use it |
| **Claude**, **OpenAI** and **Grok** (optional) | Other choices for the model that answers (Claude is the default for the software factory, section 8) | They show that adding a provider is one small file. Claude and Grok cannot make embeddings, so another provider (Gemini unless you say otherwise) makes the vectors for search |
| **OpenTelemetry** | Records a trace of each request (the steps and how long each took) | The open standard for tracing. Our spans can go to the terminal, to Langfuse, or to Grafana Cloud without a vendor library |
| **Langfuse** and **Grafana Cloud** (optional) | Dashboards for the traces | Langfuse understands model calls (prompts, answers, token counts); Grafana is a general trace viewer |
| **Vitest** | The fast, offline unit tests (`npm run test:unit`) | Quick, TypeScript works out of the box. Tests talk to pretend model servers in `test/helpers/`, so they need no key and no internet |
| **Playwright** | The browser test (`browser/app.spec.ts`) and screenshots | Drives a real Chromium browser through the real page |
| **Biome** | Linting (finding likely mistakes) and formatting | One fast tool instead of ESLint plus Prettier |
| **gitleaks** | Scans for committed secrets in CI (continuous integration, the automatic checks GitHub runs) | A leaked key is the most expensive mistake a beginner can make |
| **GitHub Actions** | Runs the checks and the factory | It lives next to the code. The factory job runs on your own computer through a *self-hosted runner* (section 8) |

## 3. How the app works, step by step

### Ingest: read the documents once

`npm run ingest` runs `src/ingest.ts`:

1. **Read** every `.md` and `.txt` file in `bakery-docs/`, sorted by name so results never depend on disk order.
2. **Chunk:** `chunkText` (`src/chunk.ts`) cuts each file into windows of 500 characters that overlap by 100, so a sentence cut at one boundary appears whole in the next chunk. Each chunk gets an id such as `menu.md#0`. Windows line endings (CRLF, carriage return and line feed) are normalized first so every computer produces the same chunks.
3. **Embed:** `embed` (`src/llm.ts`) sends the chunk texts to the embedding provider and gets back one 768-number vector per chunk.
4. **Store:** `writeChunks` (`src/store.ts`) replaces the LanceDB table `chunks` with the chunk text, source file and vector. Just before this, ingest deletes the old `embedder.json`; it writes a new one beside the table only after the chunks are saved, recording which provider and model made the vectors. Vectors from different models cannot be compared, so the app refuses to search a database made by another model and tells you to ingest again.

With the shipped documents this makes about a dozen chunks. If ingest stops halfway, no `embedder.json` is left, so questions say to run `npm run ingest`, and `npm start` ingests automatically when `embedder.json` is missing.

### Ask: one question

`answerQuestion` (`src/answer.ts`) is the single path for answering. The web server and `npm run ask "..."` both call it.

```text
 "How much is a Comet Croissant?"
        |  1. check the provider is ready and the database matches
        |  2. embed the question (kind "query")  -> 768 numbers
        v
 LanceDB, cosine search over every chunk  ->  the 3 closest chunks, each with a score
        |  3. buildPrompt (src/prompt.ts): rules + [1] [2] [3] passages + question
        v
 the answer model (the one you picked: Gemini by default)   ->  "The Comet Croissant costs $4.50. [1]"
        |  4. package: answer text + the source of each passage
        v
 { answer, sources: [{ id: "menu.md#0", score: 0.712, url: "/api/passage?id=menu.md%230" }] }
```

- **Validation first.** The server (`src/server.ts`) only accepts JSON `POST /api/ask` bodies with a non-empty `question` of at most 500 characters and at most 10,000 bytes. It listens only on `127.0.0.1` and rejects any other `Host` header, so a web page on the internet cannot reach it.
- **Search** is *flat*: the question is compared with every chunk exactly. That is instant for a dozen chunks; faster approximate indexes are a future ticket. We keep the top 3 (`TOP_K` in `src/config.ts`).
- **The prompt** says: answer using only the context, cite passages like `[1]`, and if the context lacks the answer reply exactly `I don't know based on the provided documents.`
- **Refusals show no sources.** If the answer contains that sentence, the app returns an empty source list, because listing sources next to "I don't know" would mislead.
- **Clickable sources.** Each source in the response carries a `url` of the form `/api/passage?id=<chunk id>`. The page shows each source as a link (`[1] menu.md#0 (score 0.712)`) that opens in a new tab. `GET /api/passage` looks the chunk up in LanceDB (`getChunk` in `src/store.ts`) and returns `{ id, source, text }`, so the customer can read exactly what the answer was based on, or a 404 if the id is unknown.
- **Other routes:** `GET /` serves the page and `GET /api/health` answers `{"status":"ok"}`.

### Where each piece lives

| Step | File |
| --- | --- |
| Constants (chunk size, top 3, port 2253) and settings | `src/config.ts` |
| Chunking | `src/chunk.ts` |
| The only calls to a model (`embed`, `generate`) | `src/llm.ts` |
| One file per provider, plus the one map that picks them | `src/providers/` |
| The only code that talks to LanceDB | `src/store.ts` |
| Prompt, refusal sentence, source formatting | `src/prompt.ts` |
| The whole question flow | `src/answer.ts` |

## 4. Choosing a model: Gemini, Claude, Ollama and the others

This section is about the **app's** answer model (`LLM_PROVIDER`). The software factory has its own, separate model choice (`FACTORY_AGENT`, section 8, which defaults to Claude); changing one never changes the other.

The first time `npm start` runs in a terminal, it asks once which model should answer questions:

```text
Which model should answer questions? 1) Gemini (default) 2) Claude 3) Ollama 4) OpenAI 5) Grok
```

Press Enter for Gemini, or type a number (or a name). The answer is saved as `LLM_PROVIDER=...` in your `.env` file and the question is never asked again. When there is no terminal to answer (a test, or CI (continuous integration)), the app does not ask and uses Gemini.

To change your mind later, edit `LLM_PROVIDER` in `.env` (or empty it to be asked again). Only the model that **answers** changes. The model that turns text into numbers for search is chosen separately by `EMBED_PROVIDER`.

| Choice (`LLM_PROVIDER`) | Cost | What you need |
| --- | --- | --- |
| `gemini` (default) | Free tier with limits | `GEMINI_API_KEY` from [Google AI Studio](https://aistudio.google.com/apikey) |
| `claude` | Included in a Claude subscription (Pro or Max); no per-question charge | Install [Claude Code](https://code.claude.com/docs/en/overview) and sign in once by running `claude`. No key |
| `ollama` | Free | Ollama installed with its models downloaded (see below). Works offline, no key |
| `openai` | Paid, prepaid credits | `OPENAI_API_KEY` |
| `grok` | Paid, prepaid credits | `XAI_API_KEY` from [console.x.ai](https://console.x.ai) |

`claude` runs `claude -p` (Claude Code in its non-interactive "print" mode) with the same prompt every provider gets, no tools, and the model `claude-opus-5-5`. The app removes `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` from that process, so it always uses your subscription and can never bill an API (application programming interface) account per token. If `claude` is not installed or not signed in, the app says so in one line and names the other choices. (`anthropic` is still available for people who do have a Claude API key.)

**Which model makes the embeddings when Claude answers?** Claude has no embedding model, so the vectors for search come from Gemini (`gemini-embedding-001`), and you need a `GEMINI_API_KEY` (free). The same applies to Grok. To use something else, set `EMBED_PROVIDER=openai` or `EMBED_PROVIDER=ollama` (for example, `LLM_PROVIDER=claude` with `EMBED_PROVIDER=ollama` keeps your documents' vectors on your own computer).

After changing the embedding provider, run `npm run ingest` again, because each provider's embeddings are incompatible. Changing only the answering model needs no new ingest.

More details per provider:

| `LLM_PROVIDER` | Key | Cost | Models used by default |
| --- | --- | --- | --- |
| `gemini` (default) | `GEMINI_API_KEY` | Free tier (rate limits, no credit card) | `gemini-embedding-001`, `gemini-3.5-flash-lite` |
| `claude` | none (your Claude subscription) | Subscription | `claude-opus-5-5` (answers only) |
| `ollama` | none | Free, runs offline | `nomic-embed-text`, `llama3.2` |
| `openai` | `OPENAI_API_KEY` | Prepaid credits | `text-embedding-3-small`, `gpt-6-luna` |
| `grok` | `XAI_API_KEY` | Prepaid credits | `grok-4.7` (answers only) |
| `anthropic` (the Claude API) | `ANTHROPIC_API_KEY` | Prepaid credits | `claude-haiku-5-5` (answers only) |

A ChatGPT subscription is **not** an API account: the API is billed separately. With `LLM_PROVIDER=anthropic` you must also set `EMBED_PROVIDER=gemini`, `openai` or `ollama`. `LLM_MODEL` and `LLM_EMBED_MODEL` override the default models.

### Gemini versus Ollama: the tradeoff

| | Gemini (cloud) | Ollama (your computer) |
| --- | --- | --- |
| Setup | Paste a key | Install Ollama, download about 3 GB (gigabytes) of models |
| Privacy | Your questions and the matching passages go to Google | Nothing leaves your computer |
| Answer quality | Better, and follows instructions more reliably | Small models sometimes ignore the rules or answer anyway |
| Speed | Fast, but needs internet and has rate limits | Depends on your hardware (about 4 GB of free memory) |
| Cost | Free tier, rules can change | Free, no limits |

To run offline: install Ollama (`winget install Ollama.Ollama` on Windows, `brew install ollama` then `brew services start ollama` on macOS, `curl -fsSL https://ollama.com/install.sh | sh` on Linux), run `ollama pull nomic-embed-text` and `ollama pull llama3.2`, set `LLM_PROVIDER=ollama`, then `npm run ingest` and `npm start`. Ollama's embedding model needs `search_document:` and `search_query:` prefixes on its input; `src/providers/ollama.ts` adds them.

The software factory has its own model setting (`FACTORY_AGENT`, section 8; Claude Code by default), so changing `LLM_PROVIDER` never changes the factory.

### Adding a provider

Write `src/providers/<name>.ts` implementing the interface in `src/providers/types.ts` (its models, its HTTP (HyperText Transfer Protocol) calls, its error advice), add one line to the map in `src/providers/index.ts`, add its key name to `.env.example`, and add a pretend server like `test/helpers/fakeOpenAi.ts` plus tests, so the fast tests stay offline. Any new key must also be added to the hidden-key test in `test/factory-gates.test.ts`.

## 5. Settings

Settings are environment variables; the app also reads a `.env` file. [`.env.example`](.env.example) lists every one with its default and comments. The ones you will touch:

| Variable | Default | Meaning |
| --- | --- | --- |
| `LLM_PROVIDER` | empty: `npm start` asks once; without a terminal, `gemini` | `gemini`, `claude`, `ollama`, `openai`, `grok` or `anthropic` (the Claude API) |
| `EMBED_PROVIDER` | same as `LLM_PROVIDER`; `gemini` for `claude` and `grok` | Which provider makes the vectors (required for `anthropic`) |
| `LLM_MODEL`, `LLM_EMBED_MODEL` | provider default | Override the app's answering or embedding model |
| `GEMINI_API_KEY`, `OPENAI_API_KEY`, `XAI_API_KEY`, `ANTHROPIC_API_KEY` | unset | Secrets; set the one you need (`claude` needs none) |
| `OLLAMA_HOST` | `http://localhost:11434` | Where Ollama runs |
| `PORT` | `2253` | Web server port |
| `NO_OPEN` | unset | Set to any value to stop `npm start` opening a browser |
| `DOCS_DIR`, `DB_PATH` | `bakery-docs`, `data/lancedb` | Where documents and the database live |
| `OTEL_TRACES_EXPORTER` | `none` in code, `console` in the example file | Print spans to the terminal |
| `OTEL_SERVICE_NAME` | `moonbeam-bakery-assistant` | Service name on app traces |
| `TRACE_CONTENT` | `false` in code, `true` in the example file | Record question, prompt and answer text on spans |
| `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_BASE_URL` | unset, US (United States) cloud address | Send traces to Langfuse |
| `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS` | unset | Send traces to Grafana Cloud or any OTLP (OpenTelemetry Protocol) endpoint |
| `FACTORY_AGENT`, `FACTORY_MODEL` | empty (`claude` default), provider default | Software factory mode (`claude`, `ollama`, `gemini`, `openai`, `grok`) and optional model override for `ollama` and hosted modes (section 8) |

A bad value stops the app with a message that says what to fix.

## 6. Seeing inside: tracing

How do you know *why* the app gave an answer? A **trace** is a record of one request: the steps it took, how long each took, and key facts about each. Each step is a **span**, and spans nest like a tree. The standard for this is **OpenTelemetry** (OTel); **OTLP** (the OpenTelemetry protocol) is how spans are shipped to a viewer.

One question produces:

```text
POST /api/ask                              the whole request ("bakery-question")
 +- embeddings gemini-embedding-001        the question becomes numbers
 +- retrieval                              which chunks, and their scores
 +- prompt.build                           assembling the prompt
 +- text_completion gemini-3.5-flash-lite  the model writing the answer, with token counts (or another model if you pick a different provider)
```

`src/telemetry.ts` holds all of it. With nothing configured it installs nothing, so spans cost nothing.

**`TRACE_CONTENT`.** By default a span carries only facts (ids, scores, token counts, durations). Setting `TRACE_CONTENT=true` also records the **question, prompt and answer text**, cut to 4000 characters, so you can read what the model saw. The example `.env` turns it on for learning. Turn it off (the code default) for real customers, because those texts then leave your computer for whichever viewer you use. Spans never contain vectors, keys, headers or environment variables regardless.

### Terminal

`OTEL_TRACES_EXPORTER=console` prints every finished span as JSON. This is the quickest way to see the tree.

### Langfuse (optional)

**Langfuse** is a dashboard built for model applications: it shows each trace with its prompt, answer and token counts.

1. Sign up at <https://us.cloud.langfuse.com> (choose the US region), then create an organization and a project.
2. In **Settings -> API Keys** create a key pair: a public key (`pk-lf-...`) and a secret key (`sk-lf-...`, shown once).
3. Put both in `.env`: `LANGFUSE_PUBLIC_KEY=` and `LANGFUSE_SECRET_KEY=`. Setting only one is an error; setting neither switches Langfuse off.
4. Run `npm run ask "When are you open on Sunday?"` and open the project's **Tracing** page.

No Langfuse package is used: the app sends plain OTLP to Langfuse's endpoint (details in [`docs/design/monitoring.md`](docs/design/monitoring.md)).

### Grafana Cloud (optional)

**Grafana Cloud** is a hosted monitoring service with a free tier. Its trace store is called **Tempo**. It can run at the same time as Langfuse.

1. Create a stack at <https://grafana.com> in a United States region.
2. Open **Connections -> OpenTelemetry (OTLP) -> Create token**. Grafana shows an endpoint and an `Authorization=Basic ...` header.
3. Put them in `.env` as `OTEL_EXPORTER_OTLP_ENDPOINT` and `OTEL_EXPORTER_OTLP_HEADERS`. The endpoint must be `https://` (plain `http://` only for localhost), and the app never prints the header.
4. Ask a question, then in Grafana open **Explore**, choose the data source ending in `-traces`, and search for the service `moonbeam-bakery-assistant`.

### Counting tokens

A **token** is a small piece of text (roughly three quarters of a word) that a model reads or writes; hosted models are priced by it. Every model call is appended to `data/usage.jsonl` (lines older than 90 days are dropped automatically), and `npm run usage` sums it. It counts only this app's calls on this computer. Embedding calls report no token counts, so they show as unknown, never guessed.

## 7. Tests and checks

`npm run verify` is the one command to run before you finish. It runs four gates, cheapest first, using the same code the factory uses (`factory-runtime/gates.ts`): `typecheck` (`tsc --noEmit`), `lint` (Biome), `test` (the fast Vitest suite) and `build`.

- **`npm run test:unit`:** offline, fast and free. Pretend servers and commands for all providers (`test/helpers/fake*.ts`, including Gemini, Ollama, OpenAI, Anthropic, Claude Code and the OpenAI-compatible factory endpoint) mean it needs no key. A throwaway real Git repository (`test/helpers/tempRepo.ts`) tests the factory's Git steps without touching yours.
- **`npm test`:** the unit tests, then a Playwright browser test and a screenshot gallery in `screenshots/<branch>-<commit>/index.html`. Run `npx playwright install chromium` once first. The browser test uses real Gemini when `GEMINI_API_KEY` is set, otherwise the pretend one.
- **Pull request checks** (`.github/workflows/ci.yml`) run on Ubuntu, Windows and macOS: typecheck, lint, unit tests, build, `gitleaks` (secret scan), and the Playwright browser test with screenshots posted in one comment on same-repository pull requests (using the repository secret `GEMINI_API_KEY` when set, otherwise the pretend Gemini; factory-triggered runs never receive the secret). To run the cross-platform checks and browser screenshots by hand with `GEMINI_API_KEY` on a trusted branch, start `.github/workflows/ci-full.yml` (Actions tab -> CI (full) -> Run workflow).

## 8. The software factory

The factory turns a plain-language issue into a draft pull request. It follows the **Open Factory Spec**, an open format from Warp for describing such a factory in YAML (YAML Ain't Markup Language) and Markdown files (spec: <https://github.com/warpdotdev/open-factory-spec>; our reading of it is in [`docs/design/open-factory.md`](docs/design/open-factory.md)). The description files are in `factory/`; the program that runs them is `factory-runtime/`.

### From issue to pull request

```text
you open an issue -> GitHub -> runner on your computer -> factory runtime + Claude Code (or Ollama / hosted model) -> draft pull request
```

1. **You write an issue** in plain words: what should change, how you would see it, how you would know it works. No code, no form.
2. **A trusted person starts it.** Opening the issue (as the owner, a member or a collaborator), adding the `factory` label, or commenting `/factory` starts a run. A stranger's issue starts nothing, because the factory runs code on your computer.
3. **The runner picks it up.** The **self-hosted runner** is a small GitHub program on your computer (`runs-on: self-hosted` in `.github/workflows/factory.yml`). It holds a connection open to GitHub, like a game client to a game server, so GitHub never connects into your computer. Your computer must be on, with the runner running.
4. **The runtime works in a private copy** (a Git *worktree* on branch `factory/issue-N`) and runs the stages below.
5. **The workflow publishes.** If the run finished it pushes the branch, opens a **draft pull request** ("Closes #N"), comments on the issue with the measured facts (result, path, stage table of time and tokens, checks, changed and thrown-away files, code facts, the model's spec and summary, and on errors the end of the agent log), sets exactly one label (`factory: done`, `factory: needs info` or `factory: failed`), and starts the normal checks on the branch.
6. **You review and merge** (or comment `/factory` to try again). Nothing merges itself. After a push to `main`, a failed issue gets another try on the new code, at most twice per issue (`.github/workflows/factory-retry.yml`).

### The stages

Defined in `factory/factory.yaml`, one prompt each in `factory/stages/`:

| Stage | What it does |
| --- | --- |
| **triage (and spec)** | Reads the ticket. Either asks plain-language questions about what is missing (the run stops with `factory: needs info`), or says it is *ready* and writes a **spec**: for each behavior its input, its expected result and the file and function to change. Code first gathers facts for it (`code-facts`, see below), so the ticket never has to name files |
| **write-tests** | Gets the spec, then writes one **acceptance test** for the change, in `test/acceptance/`, before any code exists. It must compile, really test the ticket, and fail today. After this stage it is locked |
| **implement** | Gets the spec too. Changes the code until `npm run verify` passes and the acceptance test passes. It may edit only `src/**`, `public/**` and new files under `test/`, and may not touch the locked test |
| **handoff** | Runs only after success. Writes the summary for the pull request |

After a stage the runtime runs **checks** (for example: the files really changed, only allowed paths were touched, `npm run verify` passes). A failed check gives the model one more attempt; if that fails too, the stage's files are thrown away and the run is marked failed. Each stage also has a time limit, a turn limit and a token budget (set in `factory/factory.yaml` as keys starting `x-`).

### Two modes: Claude Code (the default) or your own loop

One setting, `FACTORY_AGENT`, picks what runs each stage:

| `FACTORY_AGENT` | What runs the stage | Cost |
| --- | --- | --- |
| `claude` (the default) | **Claude Code** (`claude -p`, the Claude command-line program in print mode) with the model `claude-opus-5-5` at medium effort | Your Claude subscription (a monthly plan), no per-token bill |
| `ollama` | The factory's own small agent loop with a local Ollama model (`qwen2.5-coder:14b`, below) | Free, offline |
| `gemini`, `openai`, `grok` | The same agent loop, talking to that company's model | That company's API (application programming interface) bill |

**How to switch.** This is a separate question from the app's "Which model should answer questions?" (section 4, `LLM_PROVIDER`). The first time you run `npm run open-factory` at a terminal with `FACTORY_AGENT` unset, the factory asks "Which model should the factory use?", saves your answer to `.env` and never asks again (Enter picks Claude). Edit `FACTORY_AGENT=` in `.env` to change it later. In GitHub Actions, set the repository variable `FACTORY_AGENT` (Settings, Secrets and variables, Actions, Variables); when it is empty the factory uses Claude.

**Why there is no API key.** Claude Code can sign in two ways: with your **subscription** (you run `claude` once and sign in with your Claude account) or with an **API key**, which is billed for every token. The factory only ever uses the sign-in. It removes `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` from the environment of the `claude` program, and the workflow refuses to start when a key is set on the runner. The comment on the issue shows the tokens each stage used and the price Claude Code reports, labelled "what this would cost on the API; not billed on a subscription".

**What stays ours.** Claude Code only does the thinking and the editing. The factory still builds the same prompt (stage file, issue, spec, facts from the code), allows only the tools the stage needs (Triage and handoff: Read, Glob, Grep. Write-tests and implement: also Edit, Write and the test and `npm run verify` commands; no web, no `git push`), runs every check afterwards (verify, compile, acceptance-matches-spec, token budget, time limit), and does the commit, push and pull request itself. A failed check goes back to the same Claude session (`--resume`) for one repair. The guards that exist only for a small model (read-before-edit, the edit-cycle guard, the repeated-call nudge, the syntax gate on each edit) run in the Ollama loop only.

**Tradeoffs.**

- A subscription has **usage limits** (a window of about five hours). A big run uses part of it, and the factory stops with Claude Code's message when you hit it.
- **Each student needs their own subscription**, and signs in on the computer that runs the factory.
- **Ollama stays free**, offline and private, but it is much weaker on larger changes.
- Less of the loop is ours to show: with Claude Code you cannot show each model call and tool call on video the way the Ollama loop's log does. You see the prompt, the result, the turns and the tokens.

### The model in Ollama mode: `qwen2.5-coder:14b`

When `FACTORY_AGENT=ollama`, every model call in the factory goes to **Ollama** on the runner's computer with the model **`qwen2.5-coder:14b`**, at temperature 0 (so the same issue gives the same result). It is free and offline, needs no key, and needs about 12 GB of memory (16 GB of RAM, random access memory, is a comfortable minimum) and a download of about 9 GB. The factory's own small agent loop (`factory-runtime/agent.ts`) talks to Ollama directly; no other agent program is involved. Before the first stage the runtime checks that Ollama is running and the model is pulled (`ollama pull qwen2.5-coder:14b`).

### Hosted models: Gemini, OpenAI and Grok

These are the `gemini`, `openai` and `grok` choices of `FACTORY_AGENT` (the table above lists all five; Claude stays the default). The factory's own loop (`factory-runtime/agent.ts`) asks the hosted model. All three speak an **OpenAI-compatible endpoint** (see the glossary), so one piece of code covers them. `factory-runtime/providers.ts` is the one table of web address, key name and default model for each provider. Set `FACTORY_MODEL` in `.env` to use another model. Put the key in `.env` (or the runner's environment) before you choose the provider; with no key the run stops with one line.

| Provider | Key in `.env` | Default model | Cost | Get a key |
| --- | --- | --- | --- | --- |
| Gemini (Google) | `GEMINI_API_KEY` | `gemini-4-hydrogen` | Free tier (no credit card), then pay per token | <https://aistudio.google.com/apikey> |
| OpenAI | `OPENAI_API_KEY` | `gpt-6.2-sol` | Pay per token (about $2 per million tokens in, $10 out when we checked); needs a credit balance | <https://platform.openai.com/api-keys> |
| Grok (xAI) | `XAI_API_KEY` | `grok-4.7` | Pay per token (about $2 per million tokens in, $6 out when we checked); needs a credit balance | <https://console.x.ai> |

Prices and model names change; `providers.ts` links the pages where we checked them.

- **Gemini's free tier has tight limits** on requests per minute and per day, and Google changes them (see <https://ai.google.dev/gemini-api/docs/rate-limits>). A factory stage makes many requests, so it hits them. Earlier runs retried without end and hung for 27 to 49 minutes. Now the loop retries HTTP (HyperText Transfer Protocol) 429 (too many requests) and 503 (service unavailable) twice after a short wait, then fails the stage with one line such as `Gemini answered HTTP 429 after 3 tries`. Wait a few minutes and comment `/factory`, or add billing.
- **Keys** are read only from the environment (`.env`), never printed, never put in issue comments, logs or artifacts, and never given to the checks. A missing key stops the run with one line: `Set GEMINI_API_KEY in .env to use Gemini`.
- A hosted model sends your issue text and the files it reads to that company. Ollama keeps everything on your computer.

### Our extensions to the spec

The Open Factory Spec has no place for what a small local model needs: it loops, invents packages, writes code that does not parse, and undoes its own edits. So we added our own pieces. In `factory/factory.yaml` they are the keys that start with `x-`, and the code for each is one file in [`factory-runtime/extensions/`](factory-runtime/extensions/). **They are our additions to the Warp spec, not part of it.**

| Extension | What it guards against |
| --- | --- |
| `token-budget` | A stage that reads far too much text |
| `files-changed` | A stage that "finishes" without changing any file |
| `acceptance-test` | A test that does not compile, tests nothing, already passes, or touches other files |
| `code-facts` | A small model that cannot explore the code. With no model involved, code lists the files in `src/` and `public/` with their exported functions, copies in full the files the ticket's words point at, and finds the existing tests that check a function's exact output. The triage model writes its spec from these facts, so it cannot invent files or libraries |
| `acceptance-matches-spec` | A test that asserts an exact message or status code that is in neither the issue nor the spec (invented). The stage gets one more try; the message names each invented text and gives the line to write instead (a status check or `toBeDefined()`, or the strings the issue does state), then it fails |
| `spec-aim` | A spec whose "Where to change it" line names no file and function, points at a function a test pins to its exact output, or misses a place the issue names (the chat page, the route, the database lookup). Triage gets one repair turn with the exact problem; if the spec is still wrong the run goes on and the comment says so (it never fails the run alone) |
| `compile-gate` | An acceptance test that does not even compile |
| `protected-paths` | Edits outside `src/**`, `public/**` and new test files |
| `syntax-gate` | A `.ts` file left unparseable after an edit |
| `auto-format` | Formatting that only fails the lint step |
| `verify-gate` | Giving a final answer while `npm run verify` still fails |
| `read-before-edit` | Editing a file the model never read. The edit is refused, and the file's content is returned in the same answer so the next edit works |
| `edit-cycle-guard` | Making edit A, undoing it, making A again |
| `repeated-call-nudge` | Repeating one tool call forever |
| `installed-packages` | Inventing packages the project does not use |
| `auto-retry` | An issue left failed when `main` has since changed |
| `factory-agent` | Choosing the harness per run via `FACTORY_AGENT` (`claude` default, or `ollama`, `gemini`, `openai`, `grok`) and `x-claude-code` |
| `first-launch` | Asking once at a terminal which model the factory should use when `FACTORY_AGENT` is unset, and saving it to `.env` |

`factory/` itself is protected: the factory may never edit it. The spec files are checked against the spec's own JSON schemas in `factory-runtime/spec-schemas/` (copied unchanged).

## 9. What the factory can and cannot do today

The measurements below are from local Ollama mode (`qwen2.5-coder:14b`, a 14-billion-parameter model on a laptop, not a senior engineer). Claude mode (the default) is much stronger, though a human still reviews every draft pull request.

- **Works:** a simple, one-place change described in plain language. Example: add a small `/health` address that returns `ok`. The factory writes the test, writes the code, and opens a passing draft pull request.
- **Works with the spec stage (latest local results):** plain issue 50, written in plain words with no code, passes end to end now that triage writes a spec first.
- **Still fails:** plain issue 22, a change across several files. It now gets past **write-tests** (the check gives the model the exact line to write instead of invented error strings), then stops at **implement** on a small local model. Before the spec stage, issue 22 passed only when the ticket included a code-like **"Where to change it"** section naming the files and functions; the spec stage is meant to write that section itself, but a small local model does not yet aim it well enough for this issue.
- **Cannot be relied on:** large or vague tickets, anything that needs design judgment, and changes outside `src/**`, `public/**` and new tests (docs, workflows and `factory/` are off limits by design).
- **Always:** a human reads the draft pull request. Passing checks mean the code compiles, lints and passes its tests, not that it is what you wanted.

Tips for tickets: ask for one small thing, give a real example of what you expect to see, say what must not change, and, for anything that touches several files, add a "Where to change it" section. [`docs/factory-guide.md`](docs/factory-guide.md) has setup for the runner, the full troubleshooting table and a worked ticket.

## 10. Project map

```text
bakery-docs/       the bakery's documents: the only knowledge the app has
public/            the chat page (plain HTML and JavaScript)
src/               the app (config, chunk, llm, providers/, store, prompt, answer, ingest, server, telemetry, usage, ...)
test/              fast offline tests; test/helpers/ has the pretend servers; test/acceptance/ holds locked factory tests
browser/           Playwright browser test and the screenshot gallery
factory/           Open Factory Spec files: factory.yaml, stages/, workers/ (protected)
factory-runtime/   the factory's TypeScript, its extensions/ and the spec schemas
.github/workflows/ ci.yml, ci-full.yml, factory.yml, factory-retry.yml
docs/              designs (docs/design/), the factory guide, the backlog, and the published interactive explainer (docs/index.html)
data/              created at run time: lancedb/ and usage.jsonl (ignored by Git)
```

## 11. Glossary

- **Acceptance test:** the test the factory writes first. It fails before the feature exists and must pass after. Locked once written.
- **API (application programming interface) key:** a secret password for an online service. Never commit it.
- **Chunk:** a 500-character piece of a document, with a 100-character overlap on the next.
- **CI (continuous integration):** the automatic checks GitHub runs on every pull request.
- **Claude Code:** Anthropic's coding agent that runs in your terminal. In print mode (`claude -p`) it runs one task and prints the result. The factory uses it as its default mode, signed in with your subscription.
- **Cosine similarity:** how closely two vectors point the same way.
- **Draft pull request:** a proposed change nobody has merged yet.
- **Embedding / vector:** a list of numbers (768 here) that represents the meaning of a text.
- **Extension (`x-` key):** something we added to the Open Factory Spec.
- **FACTORY_AGENT:** the setting that picks what runs each stage: `claude` (default), `ollama`, `gemini`, `openai` or `grok`.
- **Flat search:** comparing the question with every stored vector exactly.
- **Hallucination:** fluent but false text from a model.
- **LLM (large language model):** a program that writes the text most likely to follow its input.
- **Ollama:** a program that runs models on your own computer.
- **OpenAI-compatible endpoint:** a web address that accepts the same chat requests as OpenAI's service (a list of messages and tools in, a reply and token counts out). Gemini and Grok offer one, so one piece of code can talk to all three.
- **OTLP (OpenTelemetry Protocol):** the standard way to send spans to a viewer.
- **Prompt:** the text sent to the model: rules, passages and question.
- **RAG (retrieval-augmented generation):** find relevant passages, give them to the model, have it answer from them.
- **Runner:** the small GitHub program on your computer that takes factory jobs.
- **Span / trace:** one step of a request / the tree of all its steps.
- **Spec (factory):** the plain description of each behavior (input, expected result, where to change it) that the triage stage writes from the ticket and facts gathered by code. Not to be confused with the Open Factory Spec.
- **Stage:** one step of a factory run: triage (which also writes the spec), write-tests, implement, handoff.
- **Subscription (versus API billing):** a subscription is a monthly plan with usage limits, and Claude Code can sign in with it. API billing charges for each token and needs an API key. The factory uses the subscription only.
- **Temperature:** the model's randomness dial; we use 0 where the model accepts it.
- **Token:** a piece of text about three quarters of a word long.
- **Vector database:** a store that finds the vectors closest to a given one. We use LanceDB.
- **Worktree:** a second working folder of the same Git repository, used so the factory never touches your own files.
