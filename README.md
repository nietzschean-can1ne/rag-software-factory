# Moonbeam Bakery Assistant (and the software factory that will grow it)

> **Design overview:** [`docs/design/README.md`](docs/design/README.md) is the entry point to the designs: decisions, repository layout, data shapes, data flow and roadmap.

A small web app that answers customers' questions about a bakery, **using only the bakery's own documents**, and shows where each answer came from. It is also a teaching project: every part is small enough to read in one sitting, and this guide explains every idea from zero. You do not need any background in artificial intelligence (AI) or web development to follow it.

- **Free:** it uses the free tier of Google's Gemini API (one free key, no model download). Ollama is an optional choice that runs everything on your own computer.
- **Cross-platform:** Windows, macOS and Linux.
- **Fast offline tests:** the main test suite (`npm run test:unit`) runs in seconds without any AI model or internet. `npm test` runs it and then a browser test that uses real Gemini when a key is available and shows you screenshots; the same screenshots appear on every pull request.

> **Status.** Version zero (milestone 0) is finished: the chat app, the tests, the checks that run on GitHub, and the designs. The *software factory* (an AI that builds new features from plain-language tickets, running on your own computer with Ollama) is built on the Open Factory Spec; see section 11. Cloud monitoring is designed but **not built yet** and is marked "coming next".

## Contents

1. [What is this, and what problem does it solve?](#1-what-is-this-and-what-problem-does-it-solve)
2. [The ideas you need (RAG explained)](#2-the-ideas-you-need-rag-explained)
3. [How the app works, step by step](#3-how-the-app-works-step-by-step)
4. [Install and run](#4-install-and-run)
5. [Using the app](#5-using-the-app)
6. [Settings](#6-settings)
7. [Seeing inside: tracing](#7-seeing-inside-tracing)
8. [Project map](#8-project-map)
9. [Why each tool was chosen](#9-why-each-tool-was-chosen)
10. [Tests and checks](#10-tests-and-checks)
11. [The software factory](#11-the-software-factory)
12. [Coming next: monitoring](#12-coming-next-monitoring)
13. [Troubleshooting](#13-troubleshooting)
14. [Tradeoffs](#14-tradeoffs)
15. [Future tickets](#15-future-tickets)
16. [Glossary](#16-glossary)

---

## 1. What is this, and what problem does it solve?

Imagine you own Moonbeam Bakery. Customers keep asking the same things: *How much is the Comet Croissant? When are you open on Sunday? What is the Wi-Fi password? Do you have gluten-free bread?* The answers are written down in a few documents. You want a chat page where a customer types a question and gets a correct answer.

The obvious idea is to ask a general chatbot. That fails for one important reason: **a chatbot does not know your bakery.** A large language model (LLM, the kind of AI behind chatbots) learned from public text. It has never seen your menu. Asked about your croissant price, it will often *make something up that sounds right*. This is called a **hallucination**, and it is the main reason you cannot simply trust a plain chatbot with business facts.

The fix is called **retrieval-augmented generation (RAG)**:

1. **Retrieve**: first look up the few passages in your own documents that are relevant to the question.
2. **Augment**: paste those passages into the instructions given to the model.
3. **Generate**: tell the model to answer *only* from those passages, and to say "I don't know" otherwise.

Because the answer comes from your text, it is checkable. The app shows the passages it used (the **sources**), so a customer, or you, can see where an answer came from.

The documents live in [`bakery-docs/`](bakery-docs/). They describe a **fictional** bakery (the Moonbeam Bakery does not exist). The app knows nothing else: ask it about football and it will say *"I don't know based on the provided documents."*

## 2. The ideas you need (RAG explained)

Read these in order; each builds on the last.

**Large language model (LLM).** A program that, given text, writes the text most likely to follow. By default we use Google's **Gemini** (the model `gemini-3.5-flash-lite`, reached through a free key). The optional offline choice is **llama3.2**, a small model from Meta that runs on a laptop through Ollama.

**Hallucination.** An LLM writing fluent but false text, because it predicts plausible words rather than looking facts up. RAG reduces this by supplying the facts.

**Prompt.** The text we send to the model: our instructions plus the passages plus the customer's question. Writing a good prompt is most of the craft. Ours is built in [`src/prompt.ts`](src/prompt.ts).

**Temperature.** A dial from 0 upward for how adventurous the model's word choices are. At high temperature the same question can give different answers (good for poems, bad for facts). We set it to **0**, so the same prompt gives the same answer.

**Chunk.** A document is too long to paste whole, and a whole document is a blurry match for a specific question. So we cut each document into small pieces called chunks. Ours are **500 characters** long, and each one **overlaps the previous by 100 characters**, so a sentence cut in half at one edge still appears whole in the next chunk. (Line endings are first normalized so Windows files, which end lines with two characters called CRLF, and Linux/macOS files, which use one called LF, give identical chunks.) Code: [`src/chunk.ts`](src/chunk.ts).

**A lesson from real testing: write topical documents.** A chunk is matched as a whole, so a chunk that mixes several topics is a blurry match for all of them. In our first corpus the opening hours shared a chunk with the address and half of the contact details; asked *Are you open on Wednesday?*, the app ranked that chunk fourth, kept only the top three, and answered *I don't know*, although the fact was in the documents. The language model was not at fault: handed that chunk, it answered correctly. Giving the opening hours their own short file ([`bakery-docs/opening-hours.md`](bakery-docs/opening-hours.md)), with each day written out, fixed it for every day of the week. When an app answers *I don't know* to something the documents cover, look at the retrieved chunks first (switch tracing on, section 7); the cause is usually retrieval, not the model.

**Embedding.** A way to turn a piece of text into a list of numbers (here **768** of them, called a *vector*, with either provider) so that **texts with similar meaning get similar numbers**. "How much is the croissant?" and "Comet Croissant - $4.50" end up close together even though they share few words. The default model that does this is Gemini's **gemini-embedding-001**, which we ask for 768 numbers and tell whether the text is a document or a query. The Ollama option uses **nomic-embed-text**, which likes a short label in front of its input saying which side of the search the text is on, so on that path we write `search_document: ` before chunks and `search_query: ` before questions.

**Vector search and cosine similarity.** Once everything is a list of numbers, "which chunks are most relevant?" becomes "which vectors point in nearly the same direction as the question's vector?" The measure for that is **cosine similarity**: 1 means the same direction (very similar meaning), 0 means unrelated, -1 means opposite. In practice our scores for good matches are well below 1; what matters is the *ranking*. The plain-code definition is in [`src/similarity.ts`](src/similarity.ts).

**Vector database.** A store built to answer "give me the vectors closest to this one". We use **LanceDB**.

**Top-k.** We keep only the *k* best chunks. Here **k = 3**. Too few and the answer may be missing; too many and we bury the model in noise.

**Source (citation).** The prompt numbers the chunks `[1]`, `[2]`, `[3]` and asks the model to cite them. Separately, *our code* (not the model) lists which chunks were retrieved and their scores, so the Sources list can never be invented by the model.

Putting it together: **chunk and embed the documents once (ingest); for each question, embed it, find the top 3 chunks, build a prompt, and let the model write the answer.**

## 3. How the app works, step by step

### Ingest (once, or whenever the documents change)

```mermaid
flowchart TD
    A["bakery-docs/*.md and *.txt<br/>(the bakery's documents)"] -->|"listDocFiles, ingest.ts<br/>(sorted, so results never depend on disk order)"| B["Read each file"]
    B -->|"chunkText, chunk.ts<br/>500 characters, 100 overlap"| C["Chunks, e.g. menu.md#0, menu.md#1"]
    C -->|"embed, llm.ts<br/>Gemini gemini-embedding-001 (default)<br/>or Ollama nomic-embed-text"| D["One 768-number vector per chunk"]
    D -->|"writeChunks, store.ts"| E[("LanceDB table 'chunks'<br/>folder data/lancedb")]
```

Run it with `npm run ingest`. It replaces whatever was stored before. With the shipped documents it produces about a dozen chunks.

### Ask (every question)

```mermaid
sequenceDiagram
    autonumber
    participant U as Customer (public/index.html)
    participant S as server.ts
    participant A as answer.ts (answerQuestion)
    participant L as llm.ts (the chosen LLM provider)
    participant D as store.ts (LanceDB)
    U->>S: POST /api/ask {"question": "..."}
    S->>S: validate: JSON, non-empty text, at most 500 characters
    S->>A: answerQuestion(question)
    A->>L: embed the question (as a query)
    L-->>A: question vector
    A->>D: 3 closest chunks by cosine similarity
    D-->>A: chunks + scores
    A->>A: buildPrompt (prompt.ts): numbered context + rules + question
    A->>L: generate (temperature 0)
    L-->>A: answer text
    A-->>S: {answer, sources}
    S-->>U: JSON
    U->>U: show the answer and its sources
```

The same function, `answerQuestion` in [`src/answer.ts`](src/answer.ts), is used by the web server **and** by the terminal command `npm run ask "question"`, so they cannot drift apart.

The rules written into every prompt:

- Answer **only** from the context.
- If the context does not contain the answer, reply exactly: `I don't know based on the provided documents.`
- Cite passages like `[1]`.

When the model gives that refusal, the app returns an empty source list (a list of sources next to "I don't know" would only confuse a customer). The retrieved chunks are still visible in the trace (section 7).

### One question as ASCII art

```text
 "How much is a Comet Croissant?"
          |  embed (gemini-embedding-001 or nomic-embed-text) -> [0.01, -0.07, ... 768 numbers]
          v
   +-----------------+   cosine similarity
   |  LanceDB table  | ---------------------->  top 3 chunks: menu.md#0 (0.7x), ...
   +-----------------+
          |  buildPrompt: rules + [1] [2] [3] + question
          v
   Gemini or llama3.2 (temperature 0)  ->  "The Comet Croissant costs $4.50. [1]"
          v
   {answer, sources: [{id: "menu.md#0", source: "menu.md", score: 0.7xx}, ...]}
```

(The scores shown are only an illustration of the format; real scores depend on the models.)

## 4. Install and run

You need **Node.js 26**, **Git**, and a **free Gemini key** (about two minutes, no credit card, no model download). The app asks Google's Gemini model to write answers and to turn text into numbers. Prefer another provider (OpenAI or Claude) or to keep everything on your own computer? See [Choosing a provider](#choosing-a-provider) and the [optional Ollama setup](#optional-run-everything-offline-with-ollama) below.

> LanceDB (the vector database) ships ready-made binaries for Windows (x64 and ARM), Linux (x64 and ARM) and **Apple Silicon** Macs. It does **not** currently ship one for Intel Macs, so use an Apple Silicon Mac, Windows or Linux.

### Step 1: get a free Gemini key

1. Open [aistudio.google.com/apikey](https://aistudio.google.com/apikey) and sign in with a Google account.
2. Choose **Create API key** and copy it.
3. In the project folder, copy `.env.example` to `.env` and paste the key after `GEMINI_API_KEY=`. The `.env` file is ignored by Git, so the key is never committed. Never share it or paste it into an issue.

### Step 2: install and start

#### Windows (PowerShell)

```powershell
winget install OpenJS.NodeJS.LTS
winget install Git.Git
# close and reopen PowerShell, then:
node --version        # must print v26 or higher
git clone https://github.com/nietzschean-can1ne/rag-software-factory.git
cd rag-software-factory
npm install
copy .env.example .env   # then put your key in .env (Step 1)
npm start
```

#### macOS (Terminal)

```bash
brew install node git
node --version        # must print v26 or higher
git clone https://github.com/nietzschean-can1ne/rag-software-factory.git
cd rag-software-factory
npm install
cp .env.example .env   # then put your key in .env (Step 1)
npm start
```

If `brew install node` gives an older version, install [nvm](https://github.com/nvm-sh/nvm) and run `nvm install` inside the project folder (it reads the version from the `.nvmrc` file).

#### Linux (shell)

```bash
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/master/install.sh | bash   # then reopen the terminal
git clone https://github.com/nietzschean-can1ne/rag-software-factory.git
cd rag-software-factory
nvm install            # reads .nvmrc and installs Node 26
npm install
cp .env.example .env   # then put your key in .env (Step 1)
npm start
```

If the key is missing, the app stops with a message that says where to get one.

### Choosing a provider

You pick one LLM (large language model) provider with `LLM_PROVIDER` in `.env` and fill in that provider's standard key. Every provider has its own cost:

| `LLM_PROVIDER` | Key to fill in | Cost | Notes |
| --- | --- | --- | --- |
| `gemini` (default) | `GEMINI_API_KEY` ([free key](https://aistudio.google.com/apikey)) | **Free tier** (rate limits apply; no credit card) | The easiest start |
| `openai` | `OPENAI_API_KEY` ([create a key](https://platform.openai.com/api-keys)) | **Prepaid API (application programming interface) credits** are needed; a few cents cover a class exercise, but with a zero balance every request fails | Embeddings come from the same account |
| `anthropic` (Claude) | `ANTHROPIC_API_KEY` ([create a key](https://platform.claude.com/settings/keys)) | **Prepaid API credits** are needed | Claude has no embedding model, so also set `EMBED_PROVIDER` (see below) |
| `ollama` | none | Free; needs about 3 GB of disk | Offline, see the next section |

A claude.ai or ChatGPT chat subscription is **not** an API account: the API is billed separately, in prepaid credits.

**Using Claude.** Search needs vectors (embeddings), and Claude does not make them, so another provider must. In `.env`:

```
LLM_PROVIDER=anthropic
ANTHROPIC_API_KEY=your-claude-key
EMBED_PROVIDER=gemini        # or openai or ollama
GEMINI_API_KEY=your-gemini-key   # the key for the EMBED_PROVIDER you chose
```

Claude answers; the embed provider only turns documents and questions into numbers. If you forget `EMBED_PROVIDER`, the app stops at start-up and tells you so. `EMBED_PROVIDER` normally defaults to `LLM_PROVIDER`, so leave it unset for every other provider.

### Optional: run everything offline with Ollama

**Ollama** runs the models on your own computer. Nothing is sent to the cloud, no key is needed, and it works without internet, but it needs about **3 GB** of disk space (llama3.2 is about 2 GB, nomic-embed-text about 270 MB) and roughly 4 GB of free memory (RAM, random access memory).

1. Install Ollama: `winget install Ollama.Ollama` (Windows), `brew install ollama` then `brew services start ollama` (macOS), or `curl -fsSL https://ollama.com/install.sh | sh` (Linux).
2. Download the models: `ollama pull nomic-embed-text` and `ollama pull llama3.2`.
3. Put `LLM_PROVIDER=ollama` in your `.env` file (or set it in the terminal), then run `npm run ingest` and `npm start`.

**Switching the embed provider or its model needs a fresh ingest.** Gemini, OpenAI and Ollama turn text into different numbers, so a database built by one cannot be searched with another. (Changing only the answer provider, for example from Gemini to Claude while `EMBED_PROVIDER=gemini` stays, needs no re-ingest.) The app records which provider and model built the database. If the setting no longer matches, `npm run ask` and the web page say so and tell you to run `npm run ingest` again, which rebuilds the database (a few seconds).

If your computer is short of memory, you can use the smaller model `llama3.2:1b` by changing `CHAT_MODEL` in [`src/providers/ollama.ts`](src/providers/ollama.ts) (and pulling that model).

### What `npm start` does

1. **Builds** the TypeScript into JavaScript in `dist/`.
2. **Ingests** the documents, but only if the database folder `data/lancedb` does not exist yet (the first start takes a little while).
3. **Starts the web server** on `http://127.0.0.1:2253`.
4. **Prints the address** and **opens your browser** to it. (It stays quiet and does not open a browser if the `CI` (continuous integration, set by automatic check systems) or `NO_OPEN` environment variable is set.)

Press `Ctrl+C` in the terminal to stop the server.

## 5. Using the app

Open the page (`npm start` does it for you) and type, for example:

- *How much is a Comet Croissant?*
- *What is the Wi-Fi password?*
- *Who founded the bakery?*
- *What time do you close on Saturday?*
- *Who won the football match?* (the app should say it does not know)

Each answer is followed by its sources, such as `[1] menu.md#0 (score 0.71)`: the chunk's name and how similar it was to your question.

| Command | What it does |
| --- | --- |
| `npm start` | Build, ingest if needed, start the server, open the browser |
| `npm run ingest` | Rebuild the database from `bakery-docs/` (do this after editing the documents) |
| `npm run ask "question"` | Ask from the terminal; prints the answer and a Sources list |
| `npm test` | Run the fast tests, then the browser test, then open a gallery page of the screenshots (see "Playwright" in section 9). Needs the one-time `npx playwright install chromium` |
| `npm run test:unit` | Only the fast tests (offline, with pretend Gemini, OpenAI, Claude and Ollama servers; no key, browser or Ollama needed). This is what `npm run verify` and the factory use |
| `npm run test:browser` | Only the browser test: save screenshots (real Gemini if `GEMINI_API_KEY` is set, otherwise a pretend Gemini) |
| `npm run typecheck` | Check types with the TypeScript compiler, without writing files |
| `npm run lint` | Check style and common mistakes with Biome |
| `npm run format` | Let Biome fix formatting |
| `npm run build` | Compile `src/` to `dist/` |
| `npm run verify` | Run every check: typecheck, lint, test, build |

Try editing a document in `bakery-docs/` (change a price), run `npm run ingest`, then ask again. That is the whole point of RAG: you change the facts, not the model.

**The web interface (application programming interface, API).** The page talks to the server with one endpoint:

```text
POST /api/ask      body: {"question": "How much is a Comet Croissant?"}
reply:             {"answer": "...", "sources": [{"id": "menu.md#0", "source": "menu.md", "score": 0.712}]}
```

Bad input is refused with a clear message: not JSON (400), empty question (400), longer than 500 characters (400), wrong HyperText Transfer Protocol (HTTP) method (405), a request that is not labelled `Content-Type: application/json` (415). If the Gemini key is missing or wrong, the free limit is reached, or (with Ollama) Ollama is not running or a model has not been downloaded, the reply says exactly what to do (status 503), for example `Run: ollama pull llama3.2`. A request body over the size limit gets 413.

The server also protects itself from other web pages you may have open. It answers only requests addressed to `127.0.0.1` or `localhost` (otherwise 403, which blocks a trick called DNS (Domain Name System) rebinding, where another site's name is pointed at your own computer), and it requires the JSON content type, which a web page on another site cannot send without a permission check (a CORS preflight, cross-origin resource sharing) that this server never grants.

## 6. Settings

Settings are **environment variables**. For convenience the app reads a file called `.env` in the project folder. Copy the example and edit it:

```bash
cp .env.example .env          # Windows: copy .env.example .env
```

| Variable | Default | Meaning |
| --- | --- | --- |
| `LLM_PROVIDER` | `gemini` | Which AI service answers: `gemini` (free key), `openai`, `anthropic` (Claude) or `ollama` (offline, no key). After changing it, run `npm run ingest` again |
| `GEMINI_API_KEY` | unset | Your Gemini key (free). A secret; needed when Gemini is the provider (or the embed provider). Never commit it |
| `OPENAI_API_KEY` | unset | Your OpenAI key (prepaid credits). A secret; needed when OpenAI is the provider (or the embed provider) |
| `ANTHROPIC_API_KEY` | unset | Your Claude key (prepaid credits). A secret; needed when `LLM_PROVIDER=anthropic` |
| `LLM_MODEL` | the provider's default | Optional: the answer model for your provider (for example `gemini-3.5-flash-lite`) |
| `LLM_EMBED_MODEL` | the provider's default | Optional: the embedding model of the embed provider. Changing it needs `npm run ingest` again |
| `EMBED_PROVIDER` | same as `LLM_PROVIDER` | Which provider turns text into vectors: `gemini`, `openai` or `ollama`. **Required when `LLM_PROVIDER=anthropic`** |
| `OLLAMA_HOST` | `http://localhost:11434` | Where Ollama is listening (used only with Ollama) |
| `GEMINI_BASE_URL`, `OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL` | each company's address | Only the tests change these (they point them at pretend servers) |
| `PORT` | `2253` | Web server port |
| `NO_OPEN` | unset | Set to any value to stop `npm start` opening a browser |
| `DOCS_DIR` | `bakery-docs` | Folder of documents to ingest |
| `DB_PATH` | `data/lancedb` | Where LanceDB stores its files |
| `OTEL_TRACES_EXPORTER` | `none` (the example file sets `console`) | `none` or `console` (section 7) |
| `OTEL_SERVICE_NAME` | `moonbeam-bakery-assistant` | Name shown on traces |
| `TRACE_CONTENT` | `false` (the example file sets `true`) | Also record question, prompt and answer text on traces |
| `LANGFUSE_BASE_URL`, `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` | example file lists the base address `https://us.cloud.langfuse.com` and empty keys | Optional: send traces to Langfuse (see "Sending traces to Langfuse" in section 7). It is on only when both keys are set; the base address defaults to the United States host. The two keys are secrets |

`.env` is listed in `.gitignore` so it is never committed. **Never put a real secret in `.env.example`**, which is committed and public. If `.env` is missing, Node prints `.env not found. Continuing without it.`; that is harmless.

The software factory has no settings of its own in `.env`: it always uses local Ollama (`OLLAMA_HOST` says where it runs) and needs no key. The models and chunk sizes are not settings; they are constants at the top of [`src/config.ts`](src/config.ts) (chunk sizes) and in each provider file in [`src/providers/`](src/providers) (models) because changing them requires re-ingesting; `LLM_MODEL` and `LLM_EMBED_MODEL` override them when you want to try another.

## 7. Seeing inside: tracing

How do you know *why* the app gave an answer? A **trace** is a record of one request: each step it took, how long each took, and key facts about each. Each step is a **span**; spans nest like a tree.

With `OTEL_TRACES_EXPORTER=console` (set in `.env.example`), every finished span is printed to the terminal. A question produces (the model names shown are for the Gemini default; with another provider they read `nomic-embed-text` and `llama3.2`):

```text
POST /api/ask                          <- the whole request (or "ask" for the command line)
 +- embeddings gemini-embedding-001    <- turning the question into numbers
 +- retrieval                          <- the vector search: which chunks, what scores
 +- prompt.build                       <- assembling the prompt
 +- text_completion gemini-3.5-flash-lite  <- the model writing the answer (token counts; with Ollama also load time)
```

Spans print when they *finish*, so you will see children before their parent. Ingest produces `ingest`, one `embeddings` span per file, and `lancedb.write`. Names and attributes follow the OpenTelemetry (OTel) "GenAI" naming conventions; the full list is in [`docs/design/monitoring.md`](docs/design/monitoring.md).

With `TRACE_CONTENT=true` the question, the full prompt (which includes the retrieved passages) and the answer are also recorded, capped at 4,000 characters. Vectors, headers and environment variables are never recorded. Turn content off before pointing traces at any shared service. With the default (`none`), tracing costs nothing and prints nothing.

### Sending traces to Langfuse (optional)

**Langfuse** is a web dashboard for AI applications. It shows each question as a tree you can click through: what was searched, which model answered, how many tokens (the small pieces of text a model counts) went in and out, and how long each step took. Its free "Hobby" plan needs no credit card. This project always uses the **United States region**.

1. Sign up at <https://us.cloud.langfuse.com> (choose the US region when asked), then create an organization and a project.
2. In the project open **Settings -> API Keys** and create a key pair: a public key (`pk-lf-...`) and a secret key (`sk-lf-...`, shown only once).
3. Paste both into your `.env` file (never commit it, and never paste keys into chat or an issue):

   ```
   LANGFUSE_PUBLIC_KEY=pk-lf-...
   LANGFUSE_SECRET_KEY=sk-lf-...
   ```

   `LANGFUSE_BASE_URL` already says `https://us.cloud.langfuse.com`. Without the two keys Langfuse is off and the app behaves exactly as before; setting only one of them is an error.
4. Run `npm run ask "When are you open on Sunday?"`, then open the **Tracing** page of your project. Traces appear within a few seconds.

What you will see: one trace per question (named `bakery-question`) whose input is the customer's question and whose output is the answer and the ids of its sources. Inside it: a **retriever** step (the question, plus the ids and scores of the three passages found), an **embedding** step, and a **generation** step (the prompt, the answer, the model, the provider and the input and output token counts). `npm run ingest` appears as its own trace (`bakery-ingest`). The terminal output from `OTEL_TRACES_EXPORTER=console` keeps working beside it.

Spans are sent in batches, so `npm run ask` and `npm run ingest` send what is left just before they exit, and `npm start` does the same when you press Ctrl+C. Because question, prompt and answer text only leave your computer when `TRACE_CONTENT=true`, set it to `false` if you do not want that text in Langfuse (you still get names, timings, models, token counts and source ids). API keys, vectors and environment variables are never recorded. If nothing shows up, check that the keys belong to the **US** project.

### Sending traces to Grafana Cloud (optional)

**Grafana Cloud** is a hosted monitoring service with a free tier. It accepts traces over **OTLP** (the OpenTelemetry protocol, the standard way to ship spans), so the app needs no special library. It can run at the same time as Langfuse.

1. Sign up at <https://grafana.com> and create a stack (your own hosted Grafana). Pick a **United States region**.
2. In your stack open **Connections -> OpenTelemetry (OTLP) -> Create token**. Grafana shows two values: an endpoint address and a header that starts with `Authorization=Basic`.
3. Put both into `.env` (the example file has them commented out; never commit `.env`, and treat the header like a password):

   ```
   OTEL_EXPORTER_OTLP_ENDPOINT=https://otlp-gateway-prod-us-east-0.grafana.net/otlp
   OTEL_EXPORTER_OTLP_HEADERS=Authorization=Basic xxx
   ```

   Without `OTEL_EXPORTER_OTLP_ENDPOINT` this is off. The app adds `/v1/traces` itself, prints one line naming the host it sends to, and never prints the header.
4. Run `npm run ask "When are you open on Sunday?"`, then in Grafana open **Explore** and choose the data source whose name ends in `-traces` (that is **Tempo**, Grafana's trace store). Search by service name `moonbeam-bakery-assistant`.

**Why not OpenLIT?** OpenLIT is a library that patches popular AI client libraries to create spans automatically. This app calls the providers with plain `fetch` and writes its spans by hand, so there is nothing for OpenLIT to hook into, and it would add dependencies for no gain.

### How many tokens am I using?

A **token** is a small piece of text (roughly three quarters of a word) that a model reads or writes. Every call the app makes to a model (turning text into numbers, or writing an answer) adds one line to `data/usage.jsonl` (JSON Lines: one JSON record per line; the file is next to the database and is not committed). Each line holds the time, provider, model, kind (`embed` or `generate`), input and output tokens, and which command made the call (`server`, `ask` or `ingest`). A token count is `null` when the provider gives none; the app never guesses. Today no provider reports tokens for embedding calls, so those lines show calls but no tokens. If the file cannot be written, the app prints a warning and still answers.

```
npm run usage              # today and the last 28 days
npm run usage -- --days 7  # a different window
```

The table groups calls per provider and model, with days running midnight to midnight Pacific Time, as Google's page does. It counts **only this app's calls on this computer**. [Google AI Studio](https://aistudio.google.com/rate-limit) is the official total for your Google project and shows your current limits; they change, so they are not copied here. The software factory's own token counts are separate: see the table in its issue comment and [`docs/factory-guide.md`](docs/factory-guide.md).

## 8. Project map

```text
bakery-docs/         the bakery's documents (the only knowledge the app has)
public/index.html    the chat page (plain HTML + JavaScript, no framework)
src/
  config.ts          constants (chunk size, top 3) and settings from environment variables
  types.ts           shared data shapes
  chunk.ts           cut text into overlapping chunks
  similarity.ts      cosine similarity (reference) and distance -> score
  llm.ts             the ONLY file the app calls for embeddings and answers (embed, generate); names no provider
  errors.ts          AppError: a message that is safe to show the user
  providers/         one small file per LLM provider: gemini.ts, openai.ts, anthropic.ts, ollama.ts, types.ts (the shared interface), index.ts (where providers are chosen)
  store.ts           the ONLY file that talks to LanceDB (write, search)
  prompt.ts          prompt text, sources list
  answer.ts          answerQuestion: the whole question flow
  ingest.ts          npm run ingest
  ask.ts             npm run ask
  server.ts          the web server and /api/ask
  start.ts           npm start: ingest if needed, serve, open browser
  open-browser.ts    opens your browser at the app's address (skipped when CI or NO_OPEN is set)
  telemetry.ts       tracing
factory/             the software factory's Open Factory Spec files, no code (section 11): factory.yaml, stages/, workers/
factory-runtime/     all the factory's TypeScript (`npm run open-factory`): run, stage, worktree, harness, agent, report, gates, guard, events, ticket. It checks the spec files against the spec's schemas (spec-schemas/, copied unchanged, never edited) and runs the blueprint. extensions/ holds what we added beyond the spec, one file each
test/                tests; test/helpers/fakeGemini.ts (the default provider), fakeOpenAi.ts, fakeAnthropic.ts and fakeOllama.ts are pretend provider servers, fakeModel.ts a pretend model for the factory
browser/             the Playwright browser test (app.spec.ts), the runner behind `npm test` (run.ts, which builds the gallery page) and shared paths; config in playwright.config.ts
docs/design/         the approved designs: README.md (overview), rag-app.md, factory.md, open-factory.md, monitoring.md
docs/backlog.md      every planned future feature, in a suggested order (the owner's menu for factory tickets)
docs/factory-guide.md  how to use the factory: setup, tickets, running, troubleshooting
.github/             Workflows: ci.yml (automatic checks, Ubuntu only), ci-full.yml (the full checks on three operating systems plus browser screenshots, started by hand) factory.yml (builds an issue on the owner's computer when a trusted person opens it, labels it `factory` or comments `/factory`) and factory-retry.yml (after a push to `main`, starts factory.yml again for issues labelled `factory: failed`, at most twice each)
AGENTS.md            quick map and rules for AI coding agents
.env.example         every setting, documented
```

## 9. Why each tool was chosen

For each choice: what it is, why we picked it, and what we passed over.

### Node.js 26 (a recent long-term-support release)

**Node.js** runs JavaScript outside a browser. Each major version is supported for a limited time; the **long-term-support (LTS)** releases get bug and security fixes for about two and a half years, and unsupported versions get none. Running an unsupported version means known security holes stay open, so we target the newest LTS line (26) and say so in `package.json` (`"engines": ">=26"`) and `.nvmrc`. Node 26 also lets us drop tools: it runs TypeScript directly, loads `.env` files, has `fetch` for web requests and a built-in web server. **Passed over:** Deno and Bun (fewer people have them installed, and LanceDB's Node package is what we need).

### TypeScript, `tsc`, and Node's built-in type stripping

**TypeScript** is JavaScript with *types*: labels such as "this is a number" that catch mistakes before the program runs. Browsers and Node run only JavaScript, so the types must be removed. Two ways:

- **Type stripping** (what we use while developing): Node 26 simply blanks out the type annotations when it loads a `.ts` file. No extra tool, no waiting. The rules: write imports with the `.ts` extension, use `import type` for types, and avoid the few TypeScript features that need real code generation (`enum`, `namespace`); the compiler flag `erasableSyntaxOnly` enforces this. Stripping does *not* check types.
- **`tsc`**, the TypeScript compiler (what we use to check and build): `npm run typecheck` (`tsc --noEmit`) checks the types without producing files, and `npm run build` compiles to plain JavaScript in `dist/`, which `npm start` runs.

**Passed over: `tsx`** (a popular tool that runs TypeScript). It works, but it is another dependency that Node 26 makes unnecessary.

### Gemini (the default) and Ollama (the offline option)

**Gemini** is Google's family of AI models, reached over the internet with a free key from Google AI Studio (the free tier needs no credit card, but has limits on how many requests you may send, and your questions and the matching passages go to Google). We made it the default because there is **nothing to download** and the answers come from a stronger model than a laptop can run. The app uses two Gemini models:

- **gemini-embedding-001** (embeddings): turns text into numbers. We ask for 768 numbers per text and say whether the text is a document or a query.
- **gemini-3.5-flash-lite** (answers): a fast, small chat model on the free tier. Google changes which models are free, so check the [rate limits page](https://ai.google.dev/gemini-api/docs/rate-limits) if answers stop working.

**OpenAI** (`LLM_PROVIDER=openai`) is reached with a key from the [OpenAI platform](https://platform.openai.com/api-keys) and prepaid credits. The app uses `text-embedding-3-small` for embeddings (asked to return 768 numbers with the `dimensions` setting, so the database layout does not change) and `gpt-6-luna`, OpenAI's most efficient model, for answers. See [embeddings](https://developers.openai.com/api/docs/guides/embeddings), [chat completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) and [models](https://developers.openai.com/api/docs/models).

**Anthropic** (`LLM_PROVIDER=anthropic`) makes Claude. It is reached with a key from the [Claude console](https://platform.claude.com/settings/keys) and prepaid credits, and the app uses `claude-haiku-5-5`, its fastest model, for answers, through the [Messages API](https://platform.claude.com/docs/en/api/messages). Claude has no embedding model, which is why `EMBED_PROVIDER` exists. Current OpenAI and Claude models choose their own randomness, so the app does not send a temperature to them (Gemini and Ollama still get temperature 0).

**Ollama** is a free program that runs AI models on your own computer and offers them over a local web address (`http://localhost:11434`). It is the **optional** choice (`LLM_PROVIDER=ollama`) when you want **no account, no key, no cost, no internet and no data leaving your machine**. It uses two models:

- **nomic-embed-text:** a small, accurate, free embedding model made for retrieval. Needs the `search_document:` / `search_query:` prefixes described above.
- **llama3.2:** a small chat model from Meta that fits an ordinary laptop. Small models sometimes ignore instructions; that is a real limit (section 14), and why the app shows its sources.

All providers are called through their web interfaces with Node's built-in `fetch`, so there is no AI library to learn, and only [`src/llm.ts`](src/llm.ts) talks to them: it picks the provider file in [`src/providers/`](src/providers) that `LLM_PROVIDER` names and passes the work on. Every cloud provider sends your questions and the matching passages to that company.

The software factory does not use this provider: it always uses local Ollama (section 11).

### Adding another LLM provider

The app talks to the LLM (large language model) in one place, [`src/llm.ts`](src/llm.ts). It never names a provider; it asks the provider file chosen by `LLM_PROVIDER` (for answers) and `EMBED_PROVIDER` (for vectors; normally the same). [`openai.ts`](src/providers/openai.ts) and [`anthropic.ts`](src/providers/anthropic.ts) were added this way. To add another (say Mistral):

1. **Write one file**, `src/providers/<name>.ts`, modelled on [`openai.ts`](src/providers/openai.ts) (answers and embeddings) or [`anthropic.ts`](src/providers/anthropic.ts) (answers only). It exports a function that takes the `Settings` and returns an object matching the `LlmProvider` interface in [`src/providers/types.ts`](src/providers/types.ts): a `name` and a `chatModel`, plus `assertReady()` (throw a friendly `AppError` when, for example, the key is missing) and `generate(prompt)` (the answer text). A provider that can also make vectors adds an `embedModel` and `embed(kind, texts)` (one vector per text, **768 numbers each** to match the database). Keep advice that only applies to this provider (where to get a key, what a 429 means) inside this file, and use status 503 for problems the user can fix and 502 for the provider's own errors, like the other files.
2. **Add one line** to the map in [`src/providers/index.ts`](src/providers/index.ts), for example `mistral: createMistral`. This is the only place providers are chosen, and `LLM_PROVIDER` accepts the new name automatically. If it can make vectors, add its name to `EMBED_PROVIDER_NAMES` in the same file.
3. **Add its settings** (such as `MISTRAL_API_KEY`) to `Settings` and `loadSettings()` in [`src/config.ts`](src/config.ts) and list them in [`.env.example`](.env.example). Use the company's own name for its key so a student can reuse the key they already have. Add the key's name to the allow-list check in `test/factory-gates.test.ts` so it is proven hidden from the factory's generated code.
4. **Add a fake server** like [`test/helpers/fakeOpenAi.ts`](test/helpers/fakeOpenAi.ts) and tests like [`test/providers.test.ts`](test/providers.test.ts), so the fast tests stay offline and free.
5. **Re-ingest** (`npm run ingest`) when you switch the embed provider or its model. The database remembers which provider and embedding model made its vectors, and the app refuses to mix them.

### LanceDB (versus a JSON file or other vector databases)

LanceDB is a vector database that runs **inside our own program** (embedded) and stores its data in a normal folder. Compared with the alternatives:

| Option | Verdict |
| --- | --- |
| A single JSON file we search ourselves | Simplest, and fine for 12 chunks. But it teaches nothing about real vector databases and does not scale. (Our first design used one.) |
| **LanceDB (chosen)** | No server to install or run, real vector-database features (including faster indexes later), one folder on disk. |
| Chroma, Qdrant, Weaviate, Milvus | Normally run as a separate server, often in Docker. More to install and keep running. |
| PostgreSQL with pgvector | Excellent in production; needs a database server. |
| Hosted databases such as Pinecone | Need an account and the internet. |

Version zero uses **flat search**: it compares the question with *every* chunk exactly. That is perfectly fast for a dozen chunks; approximate indexes are a future ticket. LanceDB is native code, so we checked it works on Node 26; CI runs the tests on Windows, macOS and Linux to keep proving it.

### OpenTelemetry

The industry standard (an open specification and libraries) for traces. Learning it teaches skills that transfer to any monitoring product, and the same spans can later be sent to Langfuse, Grafana and others without changing the app. We use only three small packages (`api`, `sdk-trace`, `context-async-hooks`) and write spans by hand. **Passed over:** the all-in-one Node SDK (about 25 packages), automatic instrumentation (magic that hides what is happening), and a vendor-only library (lock-in).

### Vitest and the fake model servers

**Vitest** is a fast test runner for TypeScript. The fast suite (`npm run test:unit`) never calls a real AI model: a real model is slow, costs quota, needs a key (so it would fail for anyone who forks the repository) and gives slightly different answers each time. Faking it is standard practice: tests stay fast, free and repeatable, and work for everybody. Real Gemini is still used where it matters: by the browser test below and by manual checks such as `npm run ask`. [`test/helpers/fakeGemini.ts`](test/helpers/fakeGemini.ts) (the default provider) and [`test/helpers/fakeOllama.ts`](test/helpers/fakeOllama.ts) are tiny web servers that pretend to be Gemini and Ollama: they turn words into numbers by hashing them (similar wording gives similar vectors), return a canned answer, and **record every request** so tests can check exactly what the app sent (the model names, the key header, the Ollama prefixes, temperature 0, three passages in the prompt). Some tests start the real commands and the real server as separate programs and talk to them over the network, exactly as you would. **Passed over:** Jest (slower setup with TypeScript), Node's own test runner (fewer conveniences).

**Why each pretend piece exists:**

| Pretend piece | Why |
| --- | --- |
| `fakeGemini.ts` and `fakeOllama.ts` (pretend web servers for the two AI services) | Fast, free, repeatable tests of the app with no key, no download and no internet. Because they record each request, tests can check exactly what the app sent |
| `fakeModel.ts` (a pretend chat model) | Lets the software factory's tests run a scripted "conversation" with the coding agent, so a factory run is deterministic and costs nothing |
| `tempRepo.ts` (a throwaway **real** Git repository in a temporary folder) | Not pretend: the factory's Git steps are tested against genuine Git, in a folder that is deleted afterwards, so your own repository is never touched |

### Playwright and the browser screenshot test

**Playwright** (a free browser automation library from Microsoft) drives a real Chromium browser like a person would. The test in [`browser/app.spec.ts`](browser/app.spec.ts) starts the app, opens the chat page, takes `01-page-loaded.png`, types the question "How much is a Comet Croissant?" (`02-question-typed.png`), clicks Ask, waits for the answer and takes `03-answer-shown.png`. It checks the answer loosely (not empty, cites `menu.md`, and with real Gemini mentions the price 4.50), never word for word, because a real model words things differently each time.

- **Two modes, chosen automatically.** If the environment variable `GEMINI_API_KEY` is set, the test uses **real Gemini** (real embeddings and a real answer). If not (a fork, or your computer without a key), it uses the pretend Gemini from the fast tests, and every screenshot is stamped **fake Gemini** in the top corner so nobody mistakes it for the real thing. The key is never printed, saved in a screenshot or committed.
- **`npm test` shows you the screenshots.** It runs the fast tests, then this browser test, writes a small gallery page `screenshots/<branch>-<short commit>/index.html` (a row per step, labeled real or fake Gemini), prints its full path and a `file://` link, and opens it in your default browser. It does not open anything when the environment variable `CI` or `NO_OPEN` is set (GitHub Actions and the factory never pop up a browser). If Chromium is missing it stops and prints the install command.
- **Run it locally:** `npm install`, then once `npx playwright install chromium` (downloads the browser), then `npm run test:browser`. To use real Gemini, set the key in your shell for that run (for example `GEMINI_API_KEY=... npm run test:browser` on macOS or Linux; the `.env` file is not read by this test).
- **Where the screenshots go locally:** `screenshots/<branch>-<short commit>/<operating system>/` (for example `screenshots/my-branch-1a2b3c4/windows/`). The folder is gitignored. A small `mode.txt` records "real Gemini" or "fake Gemini".
- **On a pull request (currently off):** The browser test and the screenshot comment are turned off on GitHub since 2026-12-15 to make the checks faster; the normal checks (CI, continuous integration) run on Ubuntu only (a Linux system), not on Windows and macOS as before. The old full checks live on in their own workflow, `.github/workflows/ci-full.yml` (**CI (full: three operating systems and browser screenshots)**), which runs only when you start it: on GitHub open the **Actions** tab, choose **CI (full ...)**, click **Run workflow** and pick a branch, or run `gh workflow run ci-full.yml --ref <branch>` (the GitHub command line tool). It needs the `GEMINI_API_KEY` secret as before, and it leaves out the pull request comment (the screenshots are in the run's artifacts, the files each run keeps). To turn them back on in the normal checks instead, in `.github/workflows/ci.yml` change `if: false` on the `browser` job to `if: true`, delete the `false &&` in the `screenshots-comment` job's `if`, and add `windows-latest` and `macos-latest` back to the `os` list of the `check` job and the `include` list of the `browser` job. When on, GitHub Actions (GitHub's built-in automation, see `.github/workflows/ci.yml`) would run the test on Ubuntu, Windows and macOS and, for pull requests from this repository, a bot posts (and later updates) **one comment** with a table: a row per step, a column per operating system, so you can see the pictures without downloading anything. The comment says whether real or fake Gemini was used and for which commit.
- **Fallback (pull requests from forks, which cannot write to this repository):** open the run's page under the **Checks** tab; the screenshots are attached as artifacts (downloadable zip files) named `screenshots-pr-<number>-<os>-<short commit>`.
- **The `screenshots` branch:** the images in the comment are stored on a special branch called `screenshots`, which has no connection to `main` (an *orphan* branch, with its own separate history), in folders `pr-<number>/<short commit>/<os>/`. **Never merge the `screenshots` branch into `main`**; it only exists to host pictures.
- **Repository owner only:** for real Gemini in CI, add the secret `GEMINI_API_KEY` in GitHub under **Settings → Secrets and variables → Actions → New repository secret**. Until it exists, CI uses the pretend Gemini and the comment says so. Secrets are never given to pull requests from forks, but a pull request from this repository runs its own code with the key, so only trust people you would give the key to, and prefer a key with a small quota.
- **The factory needs no key.** It runs on your own computer with Ollama (see "Set up your factory" in section 11), so these browser tests are the only thing that uses `GEMINI_API_KEY` in GitHub Actions.

### Biome

One fast tool that does **linting** (finding likely mistakes) and **formatting** (consistent layout). **Passed over:** ESLint plus Prettier (two tools, many plugins and configuration files).

### gitleaks

A scanner that searches code and git history for accidentally committed secrets such as API keys. A key pushed to a public repository must be treated as stolen, so we scan every pull request. In CI we run the free **gitleaks program directly** (downloaded, with its checksum verified) rather than the packaged GitHub Action, which needs a paid license for organizations.

### GitHub Actions, secrets, and `.env` (Twelve-Factor config)

**GitHub Actions** runs our checks automatically on GitHub for every pull request ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)): on Linux, Windows and macOS with Node 26 the `check` job runs typecheck, lint, the fast tests and build. A separate `browser screenshots` job runs the Playwright test on each of the three systems (section 9, "Playwright"), a `screenshots on the pull request` job then posts one comment with those pictures on pull requests from this repository, and a `gitleaks` job scans for secrets. Because some bugs appear on only one operating system (for example, Windows line endings), three systems matter.

**Settings** follow the "Twelve-Factor App" rule: *configuration lives in environment variables, never in code*. The same code then runs anywhere with different settings. Locally, a gitignored `.env` file holds them and `node --env-file-if-exists=.env` loads it. On GitHub, real secrets would live in **Actions secrets**, which are injected only when a job runs. The app needs **one secret: the key of the provider you chose** (`GEMINI_API_KEY`, `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`; none with Ollama). The software factory needs no key (it uses local Ollama). The fast tests need none; the full checks (`ci-full.yml`, started by hand) pass `GEMINI_API_KEY` only to the browser test step.

### Port 2253

Many tools claim popular ports (3000, 5173, 8000, 8080), and macOS uses 5000 for AirPlay. **2253** spells B-A-K-E on a phone keypad (2=ABC, 5=JKL, 3=DEF), is easy to remember, and collides with nothing common. The server listens on `127.0.0.1` only, so **only your own computer can reach it**, never other devices on your network. If the port is busy it exits with a message telling you to set `PORT`.

### No web framework

The server is about 100 lines of Node's built-in `http` module, and the page is one HTML file. There is nothing to learn but the real mechanics of a web request. A framework (Express, Fastify, Next.js) is a sensible later step, not a prerequisite.

## 10. Tests and checks

`npm run verify` runs the four gates, cheapest first (it uses the same gate code as the factory, `factory-runtime/gates.ts`):

1. **`typecheck`** types are consistent;
2. **`lint`** style and likely mistakes;
3. **`test`** behavior (the fast `npm run test:unit` suite);
4. **`build`** the program compiles.

`npm run verify` stays fast and offline: its test gate is `npm run test:unit`, so the factory never needs a browser. The browser test (`npm test` locally, `npm run test:browser` alone, see Playwright in section 9) needs a downloaded browser, so the normal CI (Ubuntu only) does not run it; the hand-started full checks (`ci-full.yml`) run it once per operating system.

What the tests cover: chunk boundaries, overlap and line endings; cosine similarity edge cases; the exact prompt text; that LanceDB's scores agree with our reference similarity; the full ingest and ask commands and the server (input checks, friendly errors, refusal, port in use) against the fake Gemini and the fake Ollama, including a missing key, a rejected key, the free-limit error and a provider switch; the software factory's pieces; and every tracing rule (span tree, attributes, content switch, errors). None of them need a Gemini key, Ollama or an internet connection.

## 11. The software factory



### Set up your factory

The factory runs on **your own computer**, using the AI model (Ollama, a program that runs models locally) that you install there. The path of one run is:

```
you open an issue -> GitHub -> runner on your computer -> factory + Ollama -> draft pull request
```

The **runner** is a small program from GitHub. It keeps a connection open to GitHub, like a game client talking to a game server, and when you open an issue GitHub sends the job down that connection. GitHub never connects into your computer. No API key (a secret password for an online service) and no money is needed.

Do this once (the longer version is in [`docs/factory-guide.md`](docs/factory-guide.md)):

1. **Clone and push to your own repository.** Clone (download) this project, create a new empty repository on your own GitHub account (private is recommended), point the clone at it with `git remote set-url origin <your repo URL>`, and `git push -u origin main`.
2. **Install Ollama** from [ollama.com](https://ollama.com), start it, and run `ollama pull qwen2.5-coder:14b` (a download of about 9 GB, so allow a few minutes and make sure you have the disk space). Ollama listens at `http://localhost:11434`.
3. **Install Node.js 26, Git and `gh`** (the GitHub command line, [cli.github.com](https://cli.github.com)). On Windows, Git for Windows provides the `bash` the workflow uses.
4. **Add a self-hosted runner** (a runner you host yourself). In your repository open *Settings → Actions → Runners → New self-hosted runner*, choose your operating system, and run the commands GitHub shows in a folder outside the project. Then start it with `run.cmd` (Windows) or `./run.sh` (macOS, Linux) and leave it open. Optionally install it as a service (a program your operating system keeps running) with `svc.cmd install` / `svc.cmd start` on Windows or `sudo ./svc.sh install` / `sudo ./svc.sh start` on macOS and Linux.
5. In *Settings → Actions → General → Workflow permissions* choose **Read and write permissions** and tick **Allow GitHub Actions to create and approve pull requests**. Create the `factory` label once (*Issues → Labels → New label*, or `gh label create factory --color 5319e7`).

**Security note.** A self-hosted runner runs workflow files on your computer, so only you should be able to make it run. Use a private repository, add no collaborators you do not trust, and keep your repository's Actions settings limited to you. The factory workflow starts only for the owner, members and collaborators; the automatic checks in `ci.yml` always run on GitHub's own computers, never on your runner.

### Which model the factory uses, and why

The factory uses one model: **`qwen2.5-coder:14b`**, a model built for writing code. The "14b" means about 14 billion parameters (the numbers a model learns; more of them usually means a more capable model). It replaces the smaller `qwen2.5-coder:7b` (7 billion parameters) because, in our trial runs, the smaller model wrote tests with broken imports: a file path that does not exist, or a TypeScript type used as if it were a value. A test like that cannot compile (be turned into runnable code), so the next stage has nothing to fix against. The larger model makes far fewer of those mistakes.

| | `qwen2.5-coder:7b` (before) | `qwen2.5-coder:14b` (now) |
| --- | --- | --- |
| Download | about 4.7 GB | about 9 GB |
| Memory (RAM, the computer's working space) while running | about 6 GB | about 12 GB, so 16 GB of RAM is a comfortable minimum |
| Speed | faster | roughly half as fast, so a stage takes about twice as long |
| Import mistakes in tests | frequent | much rarer |

If your computer has less than 16 GB of RAM, the factory may be very slow or may stop with an out-of-memory error. To choose another model, change the `model:` line under `workerDefaults` in `factory/factory.yaml`, run `ollama pull` for that model, and change the model name in the first step of `.github/workflows/factory.yml` too (that step checks the model is downloaded). The `OLLAMA_HOST` setting says where Ollama runs.

### How the write-tests stage keeps its test honest

The factory works in four stages: **triage and spec** (is the ticket ready? if so, what must change and where? see below), **write-tests** (write the acceptance test, a test that describes the new feature and must fail today), **implement** (write the code until that test passes) and **handoff** (report on the issue). Everything depends on the test from write-tests: the implement stage may not change it. A small model often writes a test that cannot even compile (be turned into runnable code, which the `npm run typecheck` command checks), and then nothing can be built. So write-tests has three safeguards:

1. **An example test in the prompt.** The prompt contains one short, real test, [`test/acceptance/example.test.ts`](test/acceptance/example.test.ts). It shows the correct imports (with the `.ts` ending), how to start the app and a fake model server, how to call the app, and how to give the answer a type. The model copies its shape, which is much easier than inventing it. A test in the repository checks that the prompt always matches this file, so the example itself is always compiled and run.
2. **A compile check with up to two repairs.** When the model says it is finished, the factory formats the file the way the project requires and compiles it. If there are errors, only the lines about that file are sent back to the model, which fixes them in the same conversation. After two repairs the stage stops with a message that lists the remaining errors, so a person can see exactly what went wrong.
3. **It must fail for the right reason.** The test is then run once. It has to fail on a failed `expect(...)` (the feature is missing). A test that fails because the app could not start or an import is wrong is rejected, since that proves nothing about the feature.

### The spec stage: why the factory writes down a plan first

A small model (`qwen2.5-coder:14b`) writes correct code when it is told where to change it, but it cannot plan or explore. Given only a plain issue it never opened `src/server.ts`, assumed the Express library (which the app does not use) and invented functions. Tickets are written in plain words by people who do not write code, so the factory must never ask them for file or function names. Instead the first stage, triage, also writes a **spec** (a plain description of each behavior: its input, its expected result, and where in the code to change it).

The data flow, in order:

1. **Code gathers facts** (`factory-runtime/extensions/code-facts.ts`, switched on by `x-code-facts: true` on the triage stage; no model is involved). It lists the source files in `src/` and `public/` with their exported functions and signatures, copies in full the few files the ticket's words point at (signatures only when the files would not fit the 16,384-token window), and finds, for each exported function, the existing tests that check its exact output (`toEqual`, `toStrictEqual`, `toBe` or a snapshot), so the spec can say "do not change X: test Y checks its exact output".
2. **The model writes the spec** from the ticket and those facts (`factory/stages/triage.md`): for each behavior the input, the expected result (an exact status code or message only when the ticket states it) and the file and function to change. A small gap may be listed as a stated assumption.
3. **Gaps become questions.** If the ticket does not say what should happen in a case a test would need, the stage answers with plain-language questions instead of a spec. A guess is caught by code: the check `spec-matches-ticket` (`extensions/spec-matches-ticket.ts`) rejects a spec that states a status code the ticket never writes (the model once added "other methods return 405" on its own). The run ends as `factory: needs info` and the questions are posted on the issue. Triage stays the one place that decides "needs info".
4. **The spec feeds later stages.** write-tests and implement receive it in their prompts under their own heading. The issue comment shows the facts built by code first, then the spec, marked as written by the model and not checked.
5. **The test must match the spec** (`extensions/acceptance-matches-spec.ts`, the check `acceptance-test-matches-spec`, run after write-tests): if the acceptance test asserts an exact string or status code that appears in neither the issue nor the spec, the stage gets one more try with the offending text named, and fails if the second try does too.

### Quick start: open an issue

You write a normal GitHub **issue** (a request on the repository's page) in plain words. The runner on your computer builds the feature and opens a **draft pull request** (a proposed change that nobody has merged yet).

1. **Write the issue.** *Issues → New issue*. Give it a short title and describe, in your own words: what should be different, how you would see or use it, and how you would know it works. A real example of a question and the answer you expect helps a lot. There is no form and you write no code.
2. **Opening it starts the run** when you are the repository owner (a member or collaborator works too). A stranger's issue starts nothing. Adding the `factory` label or commenting exactly `/factory` also starts a run.
3. **Watch the run.** The runner window prints `Running job`. Open the repository's *Actions* tab and click the *Factory* run for your issue. The first step checks that Ollama is running and the model is pulled, and says what to fix if not.
4. **Read the result on the issue.** The factory comments with what happened:
   - *Built:* a link to a draft pull request. Its description starts with `Closes #N`, so merging it closes the issue. Its automatic checks run on the branch `factory/issue-N`. You read the changes and decide whether to merge.
   - *Done* (label `factory: done`): the comment starts with a **Result** line and a **Path** line, then a table of the stages, the checks, the changed files and a link to the draft pull request.
   - *Needs info* (label `factory: needs info`): triage decided the ticket is not ready and lists what is missing. Edit the issue: the factory runs again by itself.
   - *Failed* (label `factory: failed`): a check failed, the factory crashed, or it refused something. The comment says which check and why, keeps the failed stage's token counts, lists its checks (a failed `compile` check, where the model gave up after 2 repairs, appears next to `token-budget`), shows "**Thrown away (<stage> failed):** <files>" for the files that stage wrote and the factory discarded, and says "No pull request was opened". Comment `/factory` to try again.
   Setting one label removes the other two. Under the facts, the comment ends with "Summary written by the model (not checked)": the only text a model wrote, kept apart so you know the rest was measured by code.
   The run's event log (`events.jsonl`) is attached to the run as an artifact (a downloadable file).
5. **Read the status label.** After every run the issue carries exactly one of `factory: done` (draft pull request opened), `factory: needs info` (the ticket or the model's work is the problem: edit the issue, or comment `/factory` to try again) or `factory: failed` (the factory itself stopped with an error). The owner creates them once (the workflow also creates them if missing): `gh label create "factory: done" --color 0e8a16`, `gh label create "factory: needs info" --color fbca04`, `gh label create "factory: failed" --color d93f0b`.

**What starts a run.** Six things: a new issue from the owner, a member or a collaborator; adding the `factory` label; a comment that is exactly `/factory` (from someone trusted; the factory reacts with 👀); editing an issue labelled `factory` and `factory: needs info`; the *Run workflow* button in the Actions tab (type the issue number); and an **automatic retry** (our own addition, not part of the Open Factory Spec). Whenever `main` changes, `.github/workflows/factory-retry.yml` looks for open issues labelled `factory: failed` (never `factory: needs info`: those wait for you to add detail), comments "automatic retry 1 of 2" on each and starts the same Factory workflow for it. The cap is **2 automatic retries per issue, ever**, counted by those comments on the issue; it stops a broken ticket from looping forever and spending your computer's time, and you can still comment `/factory` as often as you like. It skips the issue whose own draft pull request was just merged. A run for an issue waits if another run for that issue is going, so a `/factory` comment and an automatic retry never work on one issue at once. The rules are in one file, [`factory-runtime/extensions/auto-retry.ts`](factory-runtime/extensions/auto-retry.ts). Model requests use temperature 0 (no randomness in the choice of words), so the same issue gives the same result each run on the same model.

One-time setup, and how it all works, is in [`docs/factory-guide.md`](docs/factory-guide.md). The rest of this section explains how a run works inside.

> **Using it?** The step-by-step student guide is [`docs/factory-guide.md`](docs/factory-guide.md): setup checklist, a worked example ticket, how to read the result, how to open a pull request yourself, and troubleshooting. This section explains the ideas.

> **What to build next?** [`docs/backlog.md`](docs/backlog.md) lists every planned feature with its size, files, whether it needs a new dependency, and whether the factory can build it, plus a suggested order.

### The Open Factory Spec: what it asks for, and what we added

The factory is described with the **Open Factory Spec** (OFS, an open, portable format for describing a software factory, [github.com/warpdotdev/open-factory-spec](https://github.com/warpdotdev/open-factory-spec)). The spec asks for plain files: one blueprint in YAML (YAML Ain't Markup Language, a plain-text settings format) and prompts in Markdown. The folder `factory/` holds exactly those files and no code:

| What the spec asks for | Where it is |
| --- | --- |
| The blueprint: the stages, their order, who does each (`factory.yaml`) | `factory/factory.yaml` |
| One prompt per stage: triage, write-tests, implement, handoff | `factory/stages/` |
| The workers (foreman, implementer, test-writer) and their rules | `factory/workers/` |

A spec file only *describes* the factory. Something has to read it and run it, and that is `factory-runtime/` (all the TypeScript; `run.ts` is the short main path, `stage.ts` runs one stage, `worktree.ts` does the git work, `agent.ts` and `harness.ts` talk to Ollama, `report.ts` writes the issue comment). The runtime checks every spec file against the spec's own schemas (rules for what a file may contain) before it starts.

The spec cannot say everything we need, so we **added** a few things. Each one is one small file in `factory-runtime/extensions/`, and in `factory.yaml` it is a key that starts with `x-` (the spec ignores keys like that, so the files stay valid):

| What we added | Why |
| --- | --- |
| `token-budget` (`x-token-budget`) | A small model can loop forever; this stops a stage that uses too many input tokens (a token is roughly four characters) |
| `files-changed` | A stage that finished without changing any file did nothing; this says so instead of passing |
| `acceptance-test` | Checks the test the model wrote is a real test, only that file was written, and that it fails today |
| `protected-paths` | The model may change only `src/**`, `public/**` (the chat page) and new files under `test/`; never `factory/`, `.github/`, configuration, existing tests or `docs/` |
| `compile-gate` | A small model often writes a test that does not compile; this sends the compile errors back for up to two repairs, with a short hint when a value is "possibly undefined" (TS2532 or TS18048, TypeScript error codes): check it first instead of using `!` |
| `verify-gate` | The same idea for the implement stage: when the model gives its final answer, the factory formats the worktree and runs `npm run verify`, and sends any problems back in the same conversation (two repairs at most). Without it, a model that stopped with one missing import had all its work thrown away and the next attempt started from nothing |
| `read-before-edit` | A small model sometimes edits a file it never looked at, guessing what is in it, and every edit misses. If `edit_file` is called on a file the model has not read with `read_file` in this stage, the edit is not applied: the model is told to read the file first and gets the file's content in the same answer, and the file counts as read from then on, so its next edit goes through and no turn is wasted. A file the model saved itself with `write_file` counts as read. `write_file` is not affected |
| `edit-cycle-guard` | If an `edit_file` or `write_file` would bring a file back to a content it already had earlier in the stage (edits undoing each other), the change is taken back and the model is told to make one edit that does all of it |
| `installed-packages` | The prompt of a stage that writes files lists the packages in `package.json` and says to use only those and Node built-ins, so the model does not invent imports |
| `syntax-gate` | Right after each `edit_file` or `write_file` on a `.ts` file, checks that the file still parses (Node's own TypeScript stripper, then `node --check` on the result as a module, which also refuses a name declared twice; no type check, and nothing is run). If it does not, the edit is taken back and the model gets the parse error with the lines around it. One case is recognised first: `old_text` is only the first line of a block and `new_text` writes the whole block again; then the old lines of that block are replaced too, but only when every line removed also appears in `new_text` and the result parses |
| `auto-format` | `npm run verify` fails on layout alone (Biome, the formatter and linter), and a small model rarely lays code out exactly as Biome does. In a stage that writes files, the factory runs `npm run format` before the model's `run_tests` and before the stage's checks, as a person would. Every lint problem other than layout still fails |
| `repeated-call-nudge` | If the model repeats an exact tool call that already succeeded and changed nothing, it is not run again and the model is told to finish. A call that failed (for example an `edit_file` whose text did not match, or a `run_tests` whose tests failed) is not remembered and clears the memory, so the model can read the file again and retry; it is never told to finish while its tests fail. The same failing call sent again with no file changed in between gets one more sentence: change something first |

So: "this is what the spec asks for" is `factory/`; "this is what we added, and why" is `factory-runtime/extensions/`. Because the factory itself must never edit `factory/`, the spec files cannot be changed by a run.

### Routing: which stage comes next

Triage decides only one thing: **ready**, or **needs info**. If it is not ready, the run ends there and the comment lists what is missing. If it is ready, the stages run in a fixed order: **write-tests**, then **implement**, then **handoff**. There is no "next" line in the model's answer and no special branch for failures. A stage whose checks fail gets one more try with the failed check's output as feedback; if the second try fails too, or the model's own compile check still finds problems "after 2 repairs; giving up", the stage fails: its edits are thrown away and the run ends as *failed*. **Handoff runs only after every earlier stage and check succeeded**, so its text never has to talk about failure.

### Two loops

- **Inner loop** (on your computer, `factory-runtime/stage.ts`): the model writes files, the stage's **checks** (automatic checks) run, and a failure goes back to the model as feedback, once.
- **Outer loop** (on GitHub): the issue, then a draft pull request, then independent CI (continuous integration: automatic checks on every change) on Ubuntu (a Linux system), then a human merge. The browser screenshot jobs are off for now; the full three-system check, `ci-full.yml`, is started by hand.

### What one run does, step by step

The workflow runs `factory-runtime/run.ts` for the issue number. You can also run it yourself with `npm run open-factory -- 12 --unsandboxed` (12 is the issue number; Ollama must be running).

1. **Check the spec files** against the schemas and refuse any feature the runtime does not support.
2. **Read the issue** with the GitHub command line (`gh issue view --json`). The text is treated as data and is never pasted into a shell command. Only the owner, a member or a collaborator may start a run; any title and body are accepted.
3. **Make a git worktree** at `.factory/worktrees/issue-12`: a second working folder on its own branch (`factory/issue-12`), so your own files are never touched. The folder `.factory/` is ignored by git.
4. **Triage**, then **write-tests**: the model writes `test/acceptance/issue-12.test.ts`; its checks run; the file is committed and **locked**. From then on nothing may change it.
5. **Implement**: the model changes `src/**` until the locked test passes. Its checks are the token budget, files changed, protected paths, the locked test unchanged and `npm run verify`.
6. **Handoff**: the model writes a short summary. A last look checks that everything the branch changed is allowed.
7. **Write the report** (below) to `.factory/runs/issue-12/`, with the events in `events.jsonl`. Tracing spans (section 7) record the same run.

`npm run verify` runs the same gate code (`factory-runtime/gates.ts`), so the factory and you always use the same checks. Verify does not run the guard.

### What the issue comment says, and the labels

The comment is built **in code from facts the runtime measured**, not written by the model. In order: a **Result** line, a **Path** line (which stages ran), a table of the stages, the checks (with the end of a failed check's output), the changed files, any files that were **thrown away**, the sentence "No pull request was opened" unless the run finished, and last the heading "Summary written by the model (not checked)". This way a model that claims success cannot make a failed run look good.

| Label | When |
| --- | --- |
| `factory: done` | The run finished and a draft pull request was opened |
| `factory: needs info` | Only when triage says the ticket is not ready |
| `factory: failed` | Checks failed, the factory crashed, or it refused something |

Setting one of them removes the others, so an issue always has at most one.

### The built-in agent

The agent is a small program of our own (`factory-runtime/agent.ts`). It talks to Ollama and gives the model a few tools: `list_files`, `read_file`, `edit_file`, `write_file` and `run_tests`. `edit_file` changes one part of an existing file (it replaces one exact piece of text with new text) and `write_file` is for new files: a small model often breaks a file when it has to retype all of it, but it can reliably replace a few lines. If the exact text is not found, `edit_file` tries again line by line, ignoring spaces at the start and end of each line (small models often copy the indentation wrongly); when that finds exactly one place it replaces those lines and gives the new text the file's indentation if it has less. If the piece of text is still missing or appears more than once, `edit_file` changes nothing and tells the model what to fix (it names the line that is not in the file and the closest real line). An empty `old_text` adds the new text at the end of the file. qwen2.5-coder often writes its tool call as JSON in the message text, in a code fence or after a sentence saying what it will do; the loop runs the first valid call to one of the five tools it finds there, and text with no valid call is the final answer. Triage and handoff are **read-only** (`x-read-only`): they get no write tool. Each stage has limits on turns, input tokens and time. The model is asked with **temperature 0**, so it always picks its most likely next word and the same issue gives the same result each run.

### Gemini or Ollama for the app

The bakery app uses **Gemini** by default: one free key, no model download, and answers from a stronger model than a laptop can run. **Ollama** is the optional choice when you want everything to stay on your computer. The tradeoff, honestly:

| | Gemini (default) | Ollama (optional) |
| --- | --- | --- |
| Setup | One free key from Google AI Studio | Install Ollama and download about 3 GB |
| Where your text goes | **Sent to Google** (the question and the matching passages) | Never leaves your computer |
| Internet | Needed | Not needed |
| Limits | Free-tier rate limits (a limited number of requests per minute and per day); a busy class can hit them | None, but speed depends on your computer |
| Privacy of free-tier data | Google may use free-tier data to improve its products (see [Google's terms](https://ai.google.dev/gemini-api/terms)) | Not applicable |

Do not put anything private in the bakery documents or in questions while using the free Gemini tier. The app reads `LLM_PROVIDER`, `LLM_MODEL` and the provider's standard key (`GEMINI_API_KEY`, `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`), and calls the provider code in `src/providers/`. The factory does **not** use these: it always uses local Ollama. The default model is the provider's (for Gemini, `gemini-3.5-flash-lite`). **Verify at run time:** Google changes which models are free and how many requests are allowed, so check [ai.google.dev/gemini-api/docs/rate-limits](https://ai.google.dev/gemini-api/docs/rate-limits) and set `LLM_MODEL` if the default is no longer free.

### Settings and the Gemini key (for the app)

1. Open **Google AI Studio** at [aistudio.google.com/apikey](https://aistudio.google.com/apikey), sign in with a Google account, and choose **Create API key**. The free tier needs no credit card.
2. Copy `.env.example` to `.env` and set `GEMINI_API_KEY=` to your key (the key the app uses; with another provider, set `LLM_PROVIDER` and its key instead). The factory needs no key.
3. **Never commit `.env`.** It is in `.gitignore`, and gitleaks (a secret scanner) checks every pull request.

### The anti-cheating rules

A coding agent that is told "make the tests pass" can cheat by changing the tests. The factory prevents this:

- `protected-paths` accepts edits only to `src/**`, `public/**` and **new** files under `test/`. It refuses existing tests, `test/acceptance/`, snapshots, `factory/`, `.github/`, `package.json`, the lockfile, `tsconfig*.json`, `biome.json`, the Vitest config, `docs/`, `bakery-docs/` and `eval/`. Paths with `..`, absolute paths and unusual characters are refused too. Deleting or renaming files is a violation.
- The same check runs again over the final list of changed files after each stage, and once more over the whole branch at the end.
- The acceptance test is written by the write-tests stage, checked to fail today, committed and locked before implement starts. A check fails the stage if that file changes. The existing test suite is the regression check.
- `CI=true` is set so snapshot tests cannot rewrite themselves.

### The scrubbed environment

Your `.env` may hold secret keys (for the app), and the checks run code the model wrote. So every check starts with a **scrubbed environment**: only a short allowed list of variables (such as `PATH` and the temporary folder) plus `CI=true`. Every API key (`GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`) and every other variable are removed. A test proves that a secret-looking variable is invisible to a check process. The factory itself uses local Ollama and needs no key.

### What is still to come

The old one-shot "milestone 1" factory (`npm run factory`) and its issue form are gone. Planned later: a retry of failed runs that is smarter than "run it again on the new code", auto-merge after the owner has approved the first few pull requests, retrieval evaluation, and more agents. The design, with every decision explained, is in [`docs/design/open-factory.md`](docs/design/open-factory.md) and [`docs/design/factory.md`](docs/design/factory.md).

Every student runs **their own** factory on their own machine, with their own GitHub login and their own local Ollama model, so no shared secrets exist.

## 12. Coming next: monitoring

> **Partly built.** Stage 1 (terminal tracing, section 7) works today. The rest is planned: [`docs/design/monitoring.md`](docs/design/monitoring.md).

- **Stage 1 (done):** OpenTelemetry spans printed to the terminal.
- **Stage 2 (done):** the same spans are also sent to **Langfuse**, a dashboard for AI applications (free tier, no card). We always use the **United States region**: `LANGFUSE_BASE_URL=https://us.cloud.langfuse.com`. The keys go in `.env`, which stays out of git.
- **Later:** a prettier terminal tree, a trace id on each response, thumbs up/down feedback sent to Langfuse, **Sentry** (error reports) and **Grafana** (charts) for a publicly hosted version, and tracing of the factory itself.

## 13. Troubleshooting

| Symptom | Likely cause and fix |
| --- | --- |
| `OPENAI_API_KEY is not set` or `ANTHROPIC_API_KEY is not set` | You chose that provider without its key. Create one (OpenAI and Claude need prepaid credits), put it in `.env`, or switch `LLM_PROVIDER`. Status 503. |
| `Your OpenAI account has no credits left` or `Your Anthropic account has no credits left` | The key works but the prepaid balance is empty. Add credits in the provider's billing page, or use Gemini (free key) or Ollama. |
| `Claude has no embedding model, so another provider must turn documents into numbers for search` | You set `LLM_PROVIDER=anthropic` without `EMBED_PROVIDER`. Add `EMBED_PROVIDER=gemini` (or `openai` or `ollama`) and that provider's key. |
| `GEMINI_API_KEY is not set` | You are on the default Gemini provider without a key. Get a free key at [aistudio.google.com/apikey](https://aistudio.google.com/apikey), put it after `GEMINI_API_KEY=` in `.env` (copy `.env.example` first), or set `LLM_PROVIDER=ollama`. Status 503. |
| `Gemini did not accept the API key` | The key is wrong, expired or revoked (Gemini answered 401 or 403). Check `GEMINI_API_KEY` in `.env` for stray spaces or quotes, or create a new key. The app shows this as 503. |
| `Gemini says too many requests were sent` | You hit the free-tier limit (Gemini answered 429). Wait a minute and ask again; a busy class sharing one key can hit it. See [Google's rate limits](https://ai.google.dev/gemini-api/docs/rate-limits). |
| `Cannot reach Gemini` | No internet connection or Google is unreachable. Check your network, or set `LLM_PROVIDER=ollama` to work offline. |
| `The bakery database was built with ..., but the app is now set to ... Re-run: npm run ingest` | You changed `LLM_PROVIDER` (or the database came from an older version). The providers make incompatible numbers, so run `npm run ingest` to rebuild the database. |
| `Cannot reach Ollama at http://localhost:11434` | (Only with `LLM_PROVIDER=ollama`.) Ollama is not running. Open the Ollama app (Windows, macOS) or run `ollama serve` (Linux). |
| `Ollama does not have the model "llama3.2". Run: ollama pull llama3.2` | Run exactly that command (also `ollama pull nomic-embed-text`). |
| `Port 2253 is already in use` | Another copy is running, or another program has the port. Stop it, or choose another: `PORT=2300 npm start` (PowerShell: `$env:PORT=2300; npm start`). |
| The browser did not open | Open the printed address yourself. Browser opening is skipped if `CI` or `NO_OPEN` is set. |
| `The bakery documents have not been loaded yet` | Run `npm run ingest` (`npm start` does this itself). |
| Answers ignore a document you just edited | Run `npm run ingest` again; the database is not updated automatically. |
| `node: bad option: --env-file-if-exists` or syntax errors on `.ts` files | Your Node is too old. `node --version` must be 26 or higher. |
| `npm install` fails on `@lancedb` | Your platform may not have a LanceDB binary (Intel Macs do not). Use Windows, Linux or an Apple Silicon Mac. |
| A `WARN ... No existing dataset ... it will be created` line during ingest | Normal. LanceDB is telling you it is creating the table for the first time. |
| The first answer is slow (Ollama only) | Ollama loads the model into memory on first use (the trace shows it as `rag.ollama.load_ms`). Later answers are faster. |
| The answer is wrong or ignores its instructions | Small models make mistakes. Check the Sources list and the retrieval span to see whether the right passage was found. |

## 14. Tradeoffs

| Decision | Gain | Cost |
| --- | --- | --- |
| Gemini as the default provider, Ollama optional | One free key and no download; stronger answers | Questions and passages go to Google, the internet is needed, and the free tier has limits. Ollama (offline, private) is the optional alternative, with a bigger download and a weaker model |
| Embedded LanceDB, flat search | No server, exact results, simple | Compares against every chunk; fine for tiny corpora only |
| Fixed 500/100 character chunks | Easy to understand and test | May cut a table or sentence badly; smarter chunking is a ticket |
| Small models (especially llama3.2 on Ollama) | Free and private | Occasionally clumsy phrasing or ignored instructions, for example "Yes, we are closed on Mondays" |
| Top 3 chunks | Small prompts, fast | A question needing four passages is only partly answered |
| Temperature 0 | Repeatable answers | Less natural variety |
| Sources produced by code, not by the model | Cannot be invented | Shows what was *retrieved*, not necessarily what the model *used* |
| Refusal returns no sources | Cleaner for customers | The retrieved chunks are visible only in traces |
| Node built-in type stripping | No extra tool | Rules (`.ts` imports, no `enum`) and a separate type check |
| Plain `http` server, plain page | Everything visible | No streaming, no chat history, no styling system |
| Re-ingest everything every time | No update bugs | Slow for large collections (incremental ingest is a ticket) |
| Tracing off by default | Clean output, no cost | You must switch it on to see inside |
| Tracing content on in `.env.example` | Maximum learning detail | Prompts and answers appear in logs; turn off for real customer data |
| Same provider and key for the app and the factory | One signup, one key to fill in | The factory sends system and user text as one prompt, and a switch of embed provider needs a re-ingest |

## 15. Future tickets

Each of these will be a written ticket for the factory (customer or owner requests first):

- Clickable sources that show the passage; streaming answers; chat history
- A minimum-score cut-off (skip the model when nothing matches well)
- An allergen filter; PDF upload and PDF ingestion; documents in subfolders
- Incremental re-ingest (only changed files, detected by content hash)
- Smarter chunking: paragraph-aware, recursive and Markdown-aware
- Faster search: an approximate-nearest-neighbour (ANN) index
- Better retrieval: hybrid keyword search (BM25, a classic word-matching score) plus vectors, and re-ranking
- Checking that the model's `[n]` citations are valid
- Command-line options: `--top-k`, `--min-score`, `--model`, `--filter`, `--show-context`, `--json`, `--stream`
- Observability: pretty terminal tree, trace ids, feedback scores, Sentry, Grafana
- Public hosting

## 16. Glossary

| Term | Meaning |
| --- | --- |
| **AI** (artificial intelligence) | Software that performs tasks that normally need human judgment |
| **API** (application programming interface) | A defined way for one program to ask another to do something; ours is `POST /api/ask` |
| **ANN** (approximate nearest neighbour) | A faster, slightly inexact way to find close vectors |
| **BM25** (Best Matching 25) | A classic scoring formula for matching search words to documents |
| **Chunk** | A small overlapping piece of a document |
| **CI** (continuous integration) | Automatic checks that run on every change; ours is GitHub Actions |
| **Citation / source** | A pointer to the passage an answer came from |
| **Cosine similarity** | A -1 to 1 score of how alike the direction of two vectors is |
| **CRLF / LF** | Two line-ending conventions (carriage return + line feed on Windows, line feed alone on Linux and macOS) |
| **Embedding** | A vector of numbers that captures a text's meaning |
| **Environment variable** | A named setting handed to a program by the operating system |
| **Flat search** | Comparing against every stored vector; exact and simple |
| **gitleaks** | A scanner that finds committed secrets |
| **Hallucination** | A confident but made-up answer from an AI model |
| **HTTP** (HyperText Transfer Protocol) | The language browsers and servers use to talk |
| **JSON** (JavaScript Object Notation) | A text format for structured data, like `{"question": "..."}` |
| **LanceDB** | The embedded vector database we use |
| **LLM** (large language model) | An AI model that writes text, such as Gemini or llama3.2 |
| **LTS** (long-term support) | A release that receives fixes for a long time |
| **Langfuse** | A dashboard for AI traces (optional, see section 7) |
| **npm** (Node Package Manager) | The tool that installs libraries and runs our `npm run ...` commands |
| **Gemini** | Google's AI models, the default provider, reached with a free API key |
| **Ollama** | The program that runs models on your own computer (optional provider) |
| **Parameters** (the "7b" and "14b" in model names) | The numbers a model learns during training, counted in billions (b). More parameters usually means a more capable but slower model that needs more memory |
| **OTel / OpenTelemetry** | The standard for traces |
| **Prompt** | The full text sent to the model |
| **RAG** (retrieval-augmented generation) | Look up relevant text first, then generate an answer from it |
| **Span / trace** | One step of a request / the whole tree of steps |
| **Temperature** | How random the model's word choices are (we use 0) |
| **Top-k** | Keep the *k* best matches (here 3) |
| **TypeScript** | JavaScript with types |
| **Type stripping** | Node removing type labels when loading a `.ts` file |
| **Vector** | A list of numbers (here 768) |
| **YAML** (YAML Ain't Markup Language) | A plain-text format for structured settings, used by the Open Factory definition files |
| **Vector database** | A store that finds the vectors closest to a given one |
| **Vitest** | The test runner |
| **Worktree** | A second checked-out copy of a git repository, used by the factory to work safely |

## License

[MIT](LICENSE)
