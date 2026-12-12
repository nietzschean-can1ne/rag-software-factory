# Moonbeam Bakery Assistant (and the software factory that will grow it)

A small web app that answers customers' questions about a bakery, **using only the bakery's own documents**, and shows where each answer came from. It is also a teaching project: every part is small enough to read in one sitting, and this guide explains every idea from zero. You do not need any background in artificial intelligence (AI) or web development to follow it.

- **Free:** the AI models run on your own computer through Ollama. Nothing is sent to the cloud and nothing needs an account.
- **Cross-platform:** Windows, macOS and Linux.
- **Offline tests:** the whole test suite runs without any AI model.

> **Status.** Version zero (milestone 0) is finished: the chat app, the tests, the checks that run on GitHub, and the designs. The *software factory* (an AI that builds new features from tickets) and *cloud monitoring* are designed but **not built yet**. Those parts are clearly marked "coming next" below.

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
11. [Coming next: the software factory](#11-coming-next-the-software-factory)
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

**Large language model (LLM).** A program that, given text, writes the text most likely to follow. We use **llama3.2**, a small model that runs on a laptop.

**Hallucination.** An LLM writing fluent but false text, because it predicts plausible words rather than looking facts up. RAG reduces this by supplying the facts.

**Prompt.** The text we send to the model: our instructions plus the passages plus the customer's question. Writing a good prompt is most of the craft. Ours is built in [`src/prompt.ts`](src/prompt.ts).

**Temperature.** A dial from 0 upward for how adventurous the model's word choices are. At high temperature the same question can give different answers (good for poems, bad for facts). We set it to **0**, so the same prompt gives the same answer.

**Chunk.** A document is too long to paste whole, and a whole document is a blurry match for a specific question. So we cut each document into small pieces called chunks. Ours are **500 characters** long, and each one **overlaps the previous by 100 characters**, so a sentence cut in half at one edge still appears whole in the next chunk. (Line endings are first normalized so Windows files, which end lines with two characters called CRLF, and Linux/macOS files, which use one called LF, give identical chunks.) Code: [`src/chunk.ts`](src/chunk.ts).

**A lesson from real testing: write topical documents.** A chunk is matched as a whole, so a chunk that mixes several topics is a blurry match for all of them. In our first corpus the opening hours shared a chunk with the address and half of the contact details; asked *Are you open on Wednesday?*, the app ranked that chunk fourth, kept only the top three, and answered *I don't know*, although the fact was in the documents. The language model was not at fault: handed that chunk, it answered correctly. Giving the opening hours their own short file ([`bakery-docs/opening-hours.md`](bakery-docs/opening-hours.md)), with each day written out, fixed it for every day of the week. When an app answers *I don't know* to something the documents cover, look at the retrieved chunks first (switch tracing on, section 7); the cause is usually retrieval, not the model.

**Embedding.** A way to turn a piece of text into a list of numbers (here **768** of them, called a *vector*) so that **texts with similar meaning get similar numbers**. "How much is the croissant?" and "Comet Croissant - $4.50" end up close together even though they share few words. The model that does this is **nomic-embed-text**. It likes a short label in front of its input saying which side of the search the text is on, so we write `search_document: ` before chunks and `search_query: ` before questions.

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
    C -->|"embed, llm.ts<br/>'search_document: ' + text,<br/>Ollama nomic-embed-text"| D["One 768-number vector per chunk"]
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
    participant L as llm.ts (Ollama)
    participant D as store.ts (LanceDB)
    U->>S: POST /api/ask {"question": "..."}
    S->>S: validate: JSON, non-empty text, at most 500 characters
    S->>A: answerQuestion(question)
    A->>L: embed 'search_query: ' + question
    L-->>A: question vector
    A->>D: 3 closest chunks by cosine similarity
    D-->>A: chunks + scores
    A->>A: buildPrompt (prompt.ts): numbered context + rules + question
    A->>L: generate (llama3.2, temperature 0)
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
          |  embed (nomic-embed-text)            -> [0.01, -0.07, ... 768 numbers]
          v
   +-----------------+   cosine similarity
   |  LanceDB table  | ---------------------->  top 3 chunks: menu.md#0 (0.7x), ...
   +-----------------+
          |  buildPrompt: rules + [1] [2] [3] + question
          v
   llama3.2 (temperature 0)  ->  "The Comet Croissant costs $4.50. [1]"
          v
   {answer, sources: [{id: "menu.md#0", source: "menu.md", score: 0.7xx}, ...]}
```

(The scores shown are only an illustration of the format; real scores depend on the models.)

## 4. Install and run

You need four things: **Node.js 26**, **Git**, **Ollama**, and about **3 GB** of free disk space for the two models (llama3.2 is about 2 GB, nomic-embed-text about 270 MB). Roughly 4 GB of free memory (RAM) is enough for llama3.2.

> LanceDB (the vector database) ships ready-made binaries for Windows (x64 and ARM), Linux (x64 and ARM) and **Apple Silicon** Macs. It does **not** currently ship one for Intel Macs, so use an Apple Silicon Mac, Windows or Linux.

### Windows (PowerShell)

```powershell
winget install OpenJS.NodeJS.LTS
winget install Git.Git
winget install Ollama.Ollama
# close and reopen PowerShell, then:
node --version        # must print v26 or higher
ollama pull nomic-embed-text
ollama pull llama3.2
git clone https://github.com/nietzschean-can1ne/rag-software-factory.git
cd rag-software-factory
npm install
npm start
```

### macOS (Terminal)

```bash
brew install node git ollama
brew services start ollama
node --version        # must print v26 or higher
ollama pull nomic-embed-text
ollama pull llama3.2
git clone https://github.com/nietzschean-can1ne/rag-software-factory.git
cd rag-software-factory
npm install
npm start
```

If `brew install node` gives an older version, install [nvm](https://github.com/nvm-sh/nvm) and run `nvm install` inside the project folder (it reads the version from the `.nvmrc` file).

### Linux (shell)

```bash
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/master/install.sh | bash   # then reopen the terminal
curl -fsSL https://ollama.com/install.sh | sh
ollama pull nomic-embed-text
ollama pull llama3.2
git clone https://github.com/nietzschean-can1ne/rag-software-factory.git
cd rag-software-factory
nvm install            # reads .nvmrc and installs Node 26
npm install
npm start
```

If your computer is short of memory, you can use the smaller model `llama3.2:1b` by changing `CHAT_MODEL` in [`src/config.ts`](src/config.ts) (and pulling that model).

### What `npm start` does

1. **Builds** the TypeScript into JavaScript in `dist/`.
2. **Ingests** the documents, but only if the database folder `data/lancedb` does not exist yet (the first start takes a little while).
3. **Starts the web server** on `http://127.0.0.1:2253`.
4. **Prints the address** and **opens your browser** to it. (It stays quiet and does not open a browser if the `CI` or `NO_OPEN` environment variable is set.)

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
| `npm test` | Run all tests (offline; no Ollama needed) |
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

Bad input is refused with a clear message: not JSON (400), empty question (400), longer than 500 characters (400), wrong HTTP method (405), a request that is not labelled `Content-Type: application/json` (415). If Ollama is not running or a model has not been downloaded, the reply says exactly what to do (503), for example `Run: ollama pull llama3.2`.

The server also protects itself from other web pages you may have open. It answers only requests addressed to `127.0.0.1` or `localhost` (otherwise 403, which blocks a trick called DNS rebinding), and it requires the JSON content type, which a web page on another site cannot send without a permission check (a CORS preflight, cross-origin resource sharing) that this server never grants.

## 6. Settings

Settings are **environment variables**. For convenience the app reads a file called `.env` in the project folder. Copy the example and edit it:

```bash
cp .env.example .env          # Windows: copy .env.example .env
```

| Variable | Default | Meaning |
| --- | --- | --- |
| `OLLAMA_HOST` | `http://localhost:11434` | Where Ollama is listening |
| `PORT` | `2253` | Web server port |
| `NO_OPEN` | unset | Set to any value to stop `npm start` opening a browser |
| `DOCS_DIR` | `bakery-docs` | Folder of documents to ingest |
| `DB_PATH` | `data/lancedb` | Where LanceDB stores its files |
| `OTEL_TRACES_EXPORTER` | `none` (the example file sets `console`) | `none` or `console` (section 7) |
| `OTEL_SERVICE_NAME` | `moonbeam-bakery-assistant` | Name shown on traces |
| `TRACE_CONTENT` | `false` (the example file sets `true`) | Also record question, prompt and answer text on traces |
| `LANGFUSE_*` | unused | Reserved for the future Langfuse ticket (section 12) |

`.env` is listed in `.gitignore` so it is never committed. **Never put a real secret in `.env.example`**, which is committed and public. If `.env` is missing, Node prints `.env not found. Continuing without it.`; that is harmless.

The models and chunk sizes are not settings; they are constants at the top of [`src/config.ts`](src/config.ts) because changing them requires re-ingesting.

## 7. Seeing inside: tracing

How do you know *why* the app gave an answer? A **trace** is a record of one request: each step it took, how long each took, and key facts about each. Each step is a **span**; spans nest like a tree.

With `OTEL_TRACES_EXPORTER=console` (set in `.env.example`), every finished span is printed to the terminal. A question produces:

```text
POST /api/ask                      <- the whole request (or "ask" for the command line)
 +- embeddings nomic-embed-text    <- turning the question into numbers
 +- retrieval                      <- the vector search: which chunks, what scores
 +- prompt.build                   <- assembling the prompt
 +- text_completion llama3.2       <- the model writing the answer (token counts, load time)
```

Spans print when they *finish*, so you will see children before their parent. Ingest produces `ingest`, one `embeddings` span per file, and `lancedb.write`. Names and attributes follow the OpenTelemetry (OTel) "GenAI" naming conventions; the full list is in [`docs/design/monitoring.md`](docs/design/monitoring.md).

With `TRACE_CONTENT=true` the question, the full prompt (which includes the retrieved passages) and the answer are also recorded, capped at 4,000 characters. Vectors, headers and environment variables are never recorded. Turn content off before pointing traces at any shared service. With the default (`none`), tracing costs nothing and prints nothing.

## 8. Project map

```text
bakery-docs/         the bakery's documents (the only knowledge the app has)
public/index.html    the chat page (plain HTML + JavaScript, no framework)
src/
  config.ts          constants (models, chunk size, top 3) and settings from environment variables
  types.ts           shared data shapes
  chunk.ts           cut text into overlapping chunks
  similarity.ts      cosine similarity (reference) and distance -> score
  llm.ts             the ONLY file that talks to Ollama (embed, generate, friendly errors)
  store.ts           the ONLY file that talks to LanceDB (write, search)
  prompt.ts          prompt text, sources list
  answer.ts          answerQuestion: the whole question flow
  ingest.ts          npm run ingest
  ask.ts             npm run ask
  server.ts          the web server and /api/ask
  start.ts           npm start: ingest if needed, serve, open browser
  telemetry.ts       tracing
test/                tests; test/helpers/fakeOllama.ts is a pretend Ollama
docs/design/         the approved designs: rag-app.md, factory.md, monitoring.md
.github/             CI workflow (ci.yml) and the factory ticket form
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

### Ollama

A free program that runs AI models on your own computer and offers them over a local web address (`http://localhost:11434`). We chose it because the app then works **offline, with no account, no key, no cost and no data leaving your machine**. **Passed over:** cloud AI services (need accounts, keys and money, and send your data away).

**Why Ollama for the app but Gemini for the factory?** Answering a bakery question from three short passages is easy, and a small local model does it well. Writing and fixing program code is far harder: the factory's coding agent needs a much stronger model than a laptop can run. So the factory will use Google's Gemini through a free API key, while the bakery app stays fully offline and sign-up free.

### nomic-embed-text (embeddings) and llama3.2 (answers)

- **nomic-embed-text:** a small, accurate, free embedding model made for retrieval. Needs the `search_document:` / `search_query:` prefixes described above.
- **llama3.2:** a small chat model from Meta that fits an ordinary laptop. Small models sometimes ignore instructions; that is a real limit (section 14), and why the app shows its sources.

Both are called through Ollama's web interface with Node's built-in `fetch`, so there is no AI library to learn.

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

### Vitest and the fake Ollama server

**Vitest** is a fast test runner for TypeScript. Tests must never depend on a real AI model, which is slow and gives slightly different answers on different machines. So [`test/helpers/fakeOllama.ts`](test/helpers/fakeOllama.ts) is a tiny web server that pretends to be Ollama: it turns words into numbers by hashing them (similar wording gives similar vectors), returns a canned answer, and **records every request** so tests can check exactly what the app sent (the prefixes, the model names, temperature 0, three passages in the prompt). Some tests start the real commands and the real server as separate programs and talk to them over the network, exactly as you would. **Passed over:** Jest (slower setup with TypeScript), Node's own test runner (fewer conveniences).

### Biome

One fast tool that does **linting** (finding likely mistakes) and **formatting** (consistent layout). **Passed over:** ESLint plus Prettier (two tools, many plugins and configuration files).

### gitleaks

A scanner that searches code and git history for accidentally committed secrets such as API keys. A key pushed to a public repository must be treated as stolen, so we scan every pull request. In CI we run the free **gitleaks program directly** (downloaded, with its checksum verified) rather than the packaged GitHub Action, which needs a paid license for organizations.

### GitHub Actions, secrets, and `.env` (Twelve-Factor config)

**GitHub Actions** runs our checks automatically on GitHub for every pull request ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)): on Linux, Windows and macOS with Node 26 it runs typecheck, lint, test and build, and a separate job runs gitleaks. Because some bugs appear on only one operating system (for example, Windows line endings), three systems matter.

**Settings** follow the "Twelve-Factor App" rule: *configuration lives in environment variables, never in code*. The same code then runs anywhere with different settings. Locally, a gitignored `.env` file holds them and `node --env-file-if-exists=.env` loads it. On GitHub, real secrets would live in **Actions secrets**, which are injected only when a job runs. Today the app needs no secrets at all.

### Port 2253

Many tools claim popular ports (3000, 5173, 8000, 8080), and macOS uses 5000 for AirPlay. **2253** spells B-A-K-E on a phone keypad (2=ABC, 5=JKL, 3=DEF), is easy to remember, and collides with nothing common. The server listens on `127.0.0.1` only, so **only your own computer can reach it**, never other devices on your network. If the port is busy it exits with a message telling you to set `PORT`.

### No web framework

The server is about 100 lines of Node's built-in `http` module, and the page is one HTML file. There is nothing to learn but the real mechanics of a web request. A framework (Express, Fastify, Next.js) is a sensible later step, not a prerequisite.

## 10. Tests and checks

`npm run verify` runs the four gates, cheapest first:

1. **`typecheck`** types are consistent;
2. **`lint`** style and likely mistakes;
3. **`test`** behavior;
4. **`build`** the program compiles.

What the tests cover: chunk boundaries, overlap and line endings; cosine similarity edge cases; the exact prompt text; that LanceDB's scores agree with our reference similarity; the full ingest and ask commands and the server (input checks, friendly errors, refusal, port in use) against the fake Ollama; and every tracing rule (span tree, attributes, content switch, errors). None of them need Ollama or an internet connection.

## 11. Coming next: the software factory

> **Not built yet.** The design is in [`docs/design/factory.md`](docs/design/factory.md). Only the ticket form ([`.github/ISSUE_TEMPLATE/factory-feature.yml`](.github/ISSUE_TEMPLATE/factory-feature.yml)), `AGENTS.md` and CI exist today.

The goal: a **software factory** that turns a written request into a reviewed pull request with no human typing code. A student writes a ticket such as *"customers want a minimum similarity score so weak matches are ignored"*, and the factory builds it.

**The ticket form is the spec.** It asks for a summary, a usage example, "Given / When / Then" acceptance criteria, an **acceptance test** (a ready-made automatic test the finished feature must pass), the files likely involved, what is out of scope, and whether new dependencies are allowed. Incomplete tickets are rejected.

**Two loops:**

- **Inner loop** (on the student's computer): the coding agent proposes edits, the gates run, and any failure goes back to the agent as feedback. At most **3 attempts**. This is the **self-repair** step.
- **Outer loop** (on GitHub): the result becomes a pull request, which the normal CI checks independently on three operating systems before a human merges it (the first few; auto-merge only later).

**Anti-cheating.** An agent told "make the tests pass" can cheat by changing the tests. So the factory only allows edits under `src/` and brand-new test files; it refuses to touch existing tests, the locked acceptance test, configuration, `package.json`, the documents, CI and its own code, and re-checks the final diff. If it fails three times, or notices no progress, it stops and opens a draft pull request labelled `factory:needs-human`.

**Milestones:** M0 the app, CI, `AGENTS.md`, ticket form (**done**) -> M1 one-shot local run -> M2 self-repair, locked test, guard -> M3 open a pull request -> M4 watch GitHub for labelled tickets -> M5 auto-merge -> M6 retrieval evaluation -> M7 more agents, a planner, and a "red-green" check.

Every student runs **their own** factory on their own machine, using their own GitHub login and their own free Gemini key, so no shared secrets exist.

## 12. Coming next: monitoring

> **Partly built.** Stage 1 (terminal tracing, section 7) works today. The rest is planned: [`docs/design/monitoring.md`](docs/design/monitoring.md).

- **Stage 1 (done):** OpenTelemetry spans printed to the terminal.
- **Stage 2:** send the same spans to **Langfuse**, a dashboard for AI applications (free tier, no card). We always use the **United States region**: `LANGFUSE_BASE_URL=https://us.cloud.langfuse.com`. The keys go in `.env`, which stays out of git.
- **Later:** a prettier terminal tree, a trace id on each response, thumbs up/down feedback sent to Langfuse, **Sentry** (error reports) and **Grafana** (charts) for a publicly hosted version, and tracing of the factory itself.

## 13. Troubleshooting

| Symptom | Likely cause and fix |
| --- | --- |
| `Cannot reach Ollama at http://localhost:11434` | Ollama is not running. Open the Ollama app (Windows, macOS) or run `ollama serve` (Linux). |
| `Ollama does not have the model "llama3.2". Run: ollama pull llama3.2` | Run exactly that command (also `ollama pull nomic-embed-text`). |
| `Port 2253 is already in use` | Another copy is running, or another program has the port. Stop it, or choose another: `PORT=2300 npm start` (PowerShell: `$env:PORT=2300; npm start`). |
| The browser did not open | Open the printed address yourself. Browser opening is skipped if `CI` or `NO_OPEN` is set. |
| `The bakery documents have not been loaded yet` | Run `npm run ingest` (`npm start` does this itself). |
| Answers ignore a document you just edited | Run `npm run ingest` again; the database is not updated automatically. |
| `node: bad option: --env-file-if-exists` or syntax errors on `.ts` files | Your Node is too old. `node --version` must be 26 or higher. |
| `npm install` fails on `@lancedb` | Your platform may not have a LanceDB binary (Intel Macs do not). Use Windows, Linux or an Apple Silicon Mac. |
| A `WARN ... No existing dataset ... it will be created` line during ingest | Normal. LanceDB is telling you it is creating the table for the first time. |
| The first answer is slow | Ollama loads the model into memory on first use (the trace shows it as `rag.ollama.load_ms`). Later answers are faster. |
| The answer is wrong or ignores its instructions | Small models make mistakes. Check the Sources list and the retrieval span to see whether the right passage was found. |

## 14. Tradeoffs

| Decision | Gain | Cost |
| --- | --- | --- |
| Small local model (llama3.2) | Free, private, offline | Less capable than cloud models; may ignore instructions |
| Embedded LanceDB, flat search | No server, exact results, simple | Compares against every chunk; fine for tiny corpora only |
| Fixed 500/100 character chunks | Easy to understand and test | May cut a table or sentence badly; smarter chunking is a ticket |
| Small local model (llama3.2) wording | Free and private | Occasionally clumsy phrasing, for example "Yes, we are closed on Mondays" |
| Top 3 chunks | Small prompts, fast | A question needing four passages is only partly answered |
| Temperature 0 | Repeatable answers | Less natural variety |
| Sources produced by code, not by the model | Cannot be invented | Shows what was *retrieved*, not necessarily what the model *used* |
| Refusal returns no sources | Cleaner for customers | The retrieved chunks are visible only in traces |
| Node built-in type stripping | No extra tool | Rules (`.ts` imports, no `enum`) and a separate type check |
| Plain `http` server, plain page | Everything visible | No streaming, no chat history, no styling system |
| Re-ingest everything every time | No update bugs | Slow for large collections (incremental ingest is a ticket) |
| Tracing off by default | Clean output, no cost | You must switch it on to see inside |
| Tracing content on in `.env.example` | Maximum learning detail | Prompts and answers appear in logs; turn off for real customer data |
| Ollama for the app, Gemini for the factory | Offline app, strong coder | The factory needs a free Gemini key and the internet |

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
- A Gemini provider for the app
- Command-line options: `--top-k`, `--min-score`, `--model`, `--filter`, `--show-context`, `--json`, `--stream`
- Observability: Langfuse export, pretty terminal tree, trace ids, feedback scores, Sentry, Grafana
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
| **LLM** (large language model) | An AI model that writes text, such as llama3.2 |
| **LTS** (long-term support) | A release that receives fixes for a long time |
| **Langfuse** | A dashboard for AI traces (planned) |
| **npm** (Node Package Manager) | The tool that installs libraries and runs our `npm run ...` commands |
| **Ollama** | The program that runs models locally |
| **OTel / OpenTelemetry** | The standard for traces |
| **Prompt** | The full text sent to the model |
| **RAG** (retrieval-augmented generation) | Look up relevant text first, then generate an answer from it |
| **Span / trace** | One step of a request / the whole tree of steps |
| **Temperature** | How random the model's word choices are (we use 0) |
| **Top-k** | Keep the *k* best matches (here 3) |
| **TypeScript** | JavaScript with types |
| **Type stripping** | Node removing type labels when loading a `.ts` file |
| **Vector** | A list of numbers (here 768) |
| **Vector database** | A store that finds the vectors closest to a given one |
| **Vitest** | The test runner |
| **Worktree** | A second checked-out copy of a git repository, used by the factory to work safely |

## License

[MIT](LICENSE)
