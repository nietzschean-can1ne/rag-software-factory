# The software factory: a student guide

## Start here: build a feature by adding a label

This is the way to use the factory. You write an ordinary GitHub issue, add one label, and GitHub Actions (GitHub's built-in automatic runner) does the rest. There is no form and nothing to install on your computer.

**One-time setup (the owner of the repository does this once):**

1. Add the factory's Gemini key as a repository secret: **Settings → Secrets and variables → Actions → New repository secret**, name `FACTORY_GEMINI_API_KEY`. Make it a key from its **own Google Cloud project** (see "A separate key for the factory" below). If `FACTORY_GEMINI_API_KEY` is not set, the factory falls back to `GEMINI_API_KEY` (the key the app's tests use), and the run log says which secret name it used (never the value). (`ANTHROPIC_API_KEY` and `OPENAI_API_KEY` are optional and only used if `factory/factory.yaml` points a worker at that provider.)
2. Create the `factory` label (a label is a coloured tag on an issue). Run this once, signed in with the GitHub command line (`gh`):

   ```
   gh label create factory --description "Build this issue with the software factory" --color 5319e7
   ```

   Or click **Issues → Labels → New label** on GitHub and name it `factory`.
3. In **Settings → Actions → General → Workflow permissions**, tick **Allow GitHub Actions to create and approve pull requests**. Without it the factory cannot open its pull request.

**Each time you want a feature:**

1. **Write an issue in plain words.** Open **Issues → New issue**, give it a short title, and describe what you want: what should be different in the bakery assistant, how you would see it or use it, and how you would know it works. Examples with real wording help ("when I ask *Do you sell gluten-free bread?* the answer should mention the rice loaf"). Do not write code. Only people with write access to the repository (the owner, members and collaborators) may write tickets the factory accepts.
2. **Add the `factory` label** to the issue. Only people with write access can add labels, so a stranger cannot start a run.
3. **Watch the run.** Open the repository's **Actions** tab and click the **Factory** run for your issue. Each step is listed: install, run the factory, push, comment.
4. **Read the result on the issue.** The factory comments on your issue with one of three outcomes:
   - **Built:** a link to a **draft pull request** (a proposed change that is not ready to merge yet) whose description starts with `Closes #N` and explains what changed and how the test proves it. Its automatic checks (the CI workflow) start on the branch `factory/issue-N`. Read the changes, then mark it ready and merge it yourself if you agree.
   - **Needs more detail:** the factory's triage step (a first read of the ticket) lists exactly what is missing. Edit the issue, then remove and add the `factory` label again to run it again. Nothing was built and no pull request was opened.
   - **Checks failed:** the comment names the check and what went wrong. No pull request is opened. The run's event log, attached to the run on the Actions page (artifact `factory-issue-N`), has the details.

### Status labels and running again

After every run the issue has exactly one status label (the others are removed):

| Label | Meaning | What to do |
| ----- | ------- | ---------- |
| `factory: done` | A draft pull request was opened | Review it |
| `factory: needs info` | Triage handed the ticket back, or the checks still failed after the second try (a ticket or model problem) | Edit the issue, or comment `/factory` |
| `factory: failed` | The factory stopped with an error (a factory or infrastructure bug) | Wait for a fix on `main`, or comment `/factory` |

The owner can create them once with `gh label create "factory: done" --color 0e8a16`, `gh label create "factory: needs info" --color fbca04` and `gh label create "factory: failed" --color d93f0b`; the workflow also creates any that are missing.

Ways to run again (a run for the same issue waits if one is already going):

- **Edit the issue** while it has `factory` and `factory: needs info`.
- **Comment `/factory`** (nothing else in the comment) on the issue. Only the owner, members and collaborators count. The factory reacts with 👀 so you know it saw it.
- **Run workflow:** Actions tab, *Factory*, *Run workflow*, type the issue number (leave *auto_attempt* at 0).
- **Automatically when `main` changes:** every push to `main` starts the factory for open issues labelled `factory` and `factory: failed`, because the push may contain the fix. Each factory comment on an issue ends with a hidden marker (`factory-run auto=N main=<commit>`) that records how many automatic tries there have been and which `main` commit the last run used. An issue is skipped when its last run already used the current commit. After 3 automatic tries the factory comments once that it is waiting for the owner. Any run you start yourself (label, edit, `/factory`, button) resets the count.

Inside a run, a model call that fails with a rate limit (HTTP 429) or a network error is tried again up to two more times, after waiting 5 and then 20 seconds.

A run stopped because Gemini was down (HTTP 503, "unavailable") is also **not counted** as an automatic try: its comment ends with `reason=model-unavailable`, like `reason=rate-limited` for a usage limit. The next push to `main` tries again.

If the branch `factory/issue-N` already exists from an earlier run, delete it on GitHub first.

### Token budgets, limits and the table in the comment

A **token** is a small piece of text (roughly three quarters of a word) that a model reads or writes. Models are priced and limited by tokens, and the free tier of the Gemini API limits **input tokens** (what the model reads) to 250,000 per minute on `gemini-3.5-flash-lite`. An agent re-reads the whole conversation on every turn, so a long run can use millions of input tokens and hit that limit.

Every factory comment ends with a table of what each stage cost:

| Stage | Time | Input tokens | Output tokens |
| --- | --- | --- | --- |
| triage | 22 s | 41,300 | 310 |
| implement | 11 min 4 s | 512,900 | 6,200 |

- **Time** is the wall-clock time of the stage, all attempts included (a stage with checks gets a second attempt when a check fails).
- **Input tokens** is everything the model read, summed over all its requests, cached text included.
- **Output tokens** is what the model wrote, including its hidden "thinking".
- **unknown** means the agent program did not report usage. The factory never guesses. If only some calls of a stage reported usage, the table shows the sum of those, which is a lower bound. A stage whose usage is unknown cannot be checked against its budget; the check passes and says so, so the time limit and turn limit are the guard then.

The same numbers are in the event log, on the `harness.finished` event (`inputTokens`, `outputTokens`, `totalTokens`).

Each stage in `factory/factory.yaml` has three limits (our own `x-` extension fields, like `x-checks`), plus an optional backup model, `x-fallback-model` (see [Model unavailable](#model-unavailable-gemini-was-unavailable-503-for-models-)):

| Field | Meaning | triage | write-tests | implement | handoff |
| --- | --- | --- | --- | --- | --- |
| `x-max-turns` | Most turns (a turn is one model reply, possibly with tool calls) the agent may take. Only Gemini CLI has such a setting; the other agent programs ignore it. | 10 | 25 | 40 | 5 |
| `x-token-budget` | Most input tokens the stage may use, over all its attempts | 150,000 | 400,000 | 600,000 | none |
| `x-timeout-minutes` | Time before the agent program and everything it started is killed. 15 when not written. | 5 | 10 | 15 | 5 |

Implement is the largest because it reads the most code and gets a second attempt. After each stage the `token-budget` check compares the stage's input tokens with its budget. Over the budget the check fails with a message like "implement used 1,200,000 input tokens, budget 400,000.", the stage is **not** tried again (another try would spend even more), and the factory hands off with the checks-failed result. A budget is a guard rail, not a goal: raise it in `factory/factory.yaml` if good runs keep hitting it.

**Reading less.** The file `.geminiignore` (same format as `.gitignore`) tells Gemini CLI not to read `node_modules`, `package-lock.json`, `dist`, `data`, `screenshots`, `.factory` and other large generated files. Claude Code and Codex CLI have no equivalent file that this runtime relies on.

**Which model.** Triage, write-tests and handoff use `gemini-3.5-flash-lite`. Implement uses `gemini-3.8-flash`, a stronger model that Google lists as stable with a free tier ([models](https://ai.google.dev/gemini-api/docs/models), [pricing](https://ai.google.dev/gemini-api/docs/pricing), [rate limits](https://ai.google.dev/gemini-api/docs/rate-limits)). Google shows the exact free limits per model only in AI Studio ([aistudio.google.com/rate-limit](https://aistudio.google.com/rate-limit)), after you sign in. If implement keeps hitting the free limit, remove the `harness` lines from `factory/workers/implementer/worker.md` to use the default model again.

**Usage limits (quota).** When the model service says the free (or paid) quota is used up (HTTP 429, "Quota exceeded", `RESOURCE_EXHAUSTED`), the factory stops the stage and the issue gets a short message: which limit, which model, and "try again later or use a key from another Google Cloud project". A per-minute limit is tried again after 5 and 20 seconds; a daily limit is not. Gemini CLI itself is limited to 3 attempts per request, so it no longer retries for half an hour. The program's full error output stays in the run log (the event log) and is never pasted into the issue. The label is still `factory: failed`, but the hidden marker says `reason=rate-limited` and such a run does **not** count as one of the 3 automatic tries.

### Why the checks are started by hand on the factory's branch

GitHub does not start other workflows for a pull request opened with the built-in `GITHUB_TOKEN` (a safety rule against endless loops). So the Factory workflow starts the CI workflow on the new branch itself (`gh workflow run ci.yml --ref factory/issue-N`; CI has a `workflow_dispatch` trigger for this). The results appear on the pull request, because they belong to the same commit. Because a model wrote that branch, two safeguards apply: before any pull request is opened the runtime checks every file the whole run changed (only `src/` and new files under `test/` are allowed, never workflow files or configs), and CI runs started this way never receive the Gemini key (the browser test uses the fake model).

### The rest of this guide: milestone 1 on your own computer

The sections below describe milestone 1, the older factory you run on your own computer with `npm run factory -- <issue#>`. It still works, but it is **not** the label flow above, and **the issue form it used is gone**. Milestone 1 reads an issue only if you write it by hand with the section headings described in section 2 (including a block of Vitest test code). The label flow above does not need any of that.

## The factory's own agent loop and its model (Ollama)

**What changed.** The factory no longer needs an outside agent program (Gemini CLI, Claude Code or Codex) or a paid or limited model. Every model call goes to **Ollama** (a program that runs AI models on your own computer) and its model **qwen2.5-coder:7b** (a small model made for writing code; "7b" means 7 billion parameters, the numbers a model learns). Why: it is free, it has no daily request limit (Gemini's free tier allows only 20 requests a day for the model the factory used), and it needs only about 6 GB of memory. The cost is speed and skill: a small local model is slower and makes more mistakes than a big hosted one, which is why each stage has a generous time limit and the checks decide whether its work is good.

**One-time setup on the computer that runs the factory:**

1. Install Ollama from <https://ollama.com> and start it (the app, or `ollama serve`).
2. Download the model: `ollama pull qwen2.5-coder:7b` (about 4.7 GB).

Before the first stage the runtime asks Ollama for its models (`GET /api/tags`). If Ollama is not running it stops with "Ollama is not reachable ... Start Ollama"; if the model is missing it stops with "Run: ollama pull qwen2.5-coder:7b". If Ollama runs on another computer, set `OLLAMA_HOST` (default `http://localhost:11434`).

**How the loop works.** The file [`factory-runtime/agent.ts`](../factory-runtime/agent.ts) is about 300 lines and uses only the built-in `fetch`. Here is the path of one stage:

```
GitHub issue
  -> stage prompt (the worker's rules + the stage's task + the ticket + earlier results)
  -> Ollama   POST /api/chat   (messages + the list of tools)
  -> the model answers with a tool call, for example read_file {"path": "src/server.ts"}
  -> the loop runs the tool inside the repository folder
  -> the result is added to the conversation and sent to Ollama again
  -> ... until the model answers without a tool call (the stage is done) or x-max-turns is reached
  -> the runtime runs the stage's checks, commits, and goes to the next stage
  -> after handoff: draft pull request
```

The model has four tools: `list_files(dir)`, `read_file(path)`, `write_file(path, content)` and `run_tests()` (runs `npm run test:unit`, returns the last 40 lines). Every path is checked: anything outside the repository folder (`..`) or inside `.git` is refused and the model is told so. Some models write a tool call as JSON text instead of the proper field; the loop accepts that too when it is a valid call to one of the four tools.

**Tokens and limits.** Ollama reports `prompt_eval_count` (input tokens) and `eval_count` (output tokens) for each turn; the loop adds them up for the token table and for `x-token-budget`. `num_ctx` (the context window: how many tokens the model can hold at once) is set to 16384, because Ollama's own default is only 2,048 to 4,096 and silently drops the start of the conversation, which is where the instructions are. Stage limits are in `factory/factory.yaml` with the reasoning for each number.

**Where to look when a run fails.** Every turn is written to `<stage>.ollama.log` in the run folder (and shown as the log tail in the issue comment): the tokens, each tool call with its arguments shortened, and the size of each result.

**Switching back.** To use Gemini again, replace the `harness` block in `factory/factory.yaml` with the commented Gemini example there. The other harness types (`gemini`, `claude-code`, `codex`) still work.

---

# Milestone 1 on your own computer

> **Which factory is current?** This guide covers the milestone 1 factory, the one that runs today with `npm run factory`. It is being rebuilt on the Open Factory Spec (a portable YAML-and-Markdown format for software factories); see [`design/open-factory.md`](design/open-factory.md). The new runtime (`npm run open-factory`) has not been run for real yet, so follow this guide. The default model is the same Gemini model the app uses (`GEMINI_CHAT_MODEL` in `src/providers/gemini.ts`).


This guide shows you how to use the factory from start to finish: set it up, write a ticket, run it, read the result, turn the result into a pull request, and fix the most common problems.

The factory is a program in the `factory/` folder. You give it a **ticket** (a GitHub issue filled in with a fixed form). It asks an AI model to write the code, then runs the repository's checks on the result. It never touches your own files: all its work happens in a separate folder (a *worktree*, explained in section 4). Why it is built this way is explained in [`design/factory.md`](design/factory.md); this guide is only about *using* it.

**Milestone 1 is a one-shot run.** The model gets one attempt. The factory does not retry, does not open a pull request and does not watch GitHub for new issues. You do those steps yourself, and this guide shows how.

Words used in this guide:

- **Issue**: a request on the repository's GitHub page.
- **Pull request**: a proposal to merge a branch into `main`, reviewed on GitHub.
- **Gate**: an automatic check. The factory runs five in order: `guard`, `typecheck`, `lint`, `test`, `build`.
- **Worktree**: a second working folder of the same repository, on its own branch, so your main folder stays untouched.
- **Acceptance test**: a test, written by you inside the ticket, that fails today and must pass when the feature is done.
- **Gemini**: Google's AI model family. The factory uses it through a free key.
- **HTTP** (Hypertext Transfer Protocol): the language browsers and programs use to talk to web servers. An HTTP status code such as 429 is the server's short answer.


### A separate key for the factory

Google's free-tier limits (requests, input tokens per minute, and a daily total) are counted **per Google Cloud project** (the account-like container a key belongs to), not per key. The app's CI (continuous integration, the automatic checks) browser tests and the factory used to share one key, so each used up the other's daily quota and runs failed with HTTP 429 ("too many requests"). Give the factory its own key in a different project:

1. Open [Google AI Studio](https://aistudio.google.com/apikey) and choose **Create API key**.
2. When asked, choose **Create a new project** (or pick a project that is not the one behind your `GEMINI_API_KEY`). Using the same project again would share the quota and change nothing.
3. Copy the key and save it as the repository secret `FACTORY_GEMINI_API_KEY` (Settings → Secrets and variables → Actions → New repository secret).
4. Keep `GEMINI_API_KEY` for `ci.yml`'s browser screenshots; the factory no longer touches it once the new secret exists.

**Why `gemini-3.8-flash` and not Flash-Lite?** Every stage (triage, write the tests, implement, hand off) uses `gemini-3.8-flash`. Flash-Lite is a smaller, cheaper model and was too weak for writing code and tests. The backup model used when a stage's model is unavailable is `gemini-3.6-flash`, the previous Flash generation, which also has a free tier (checked on Google's [pricing page](https://ai.google.dev/gemini-api/docs/pricing)). Google changes which models are free, so check that page if a stage reports "model not found".

## Contents

1. [Setup checklist](#1-setup-checklist)
2. [Writing a ticket](#2-writing-a-ticket)
3. [Running the factory and reading the result](#3-running-the-factory-and-reading-the-result)
4. [After the run: inspect, check, open a pull request, clean up](#4-after-the-run-inspect-check-open-a-pull-request-clean-up)
5. [Troubleshooting](#5-troubleshooting)

## 1. Setup checklist

You do this once. Tick each box as you go. Nothing in this section runs the factory or calls Gemini.

- [ ] **Node.js 26 or newer.** The repository requires it (`"engines": { "node": ">=26" }` in `package.json`, and `.nvmrc` says `26`). Check with:

  ```bash
  node --version
  ```

  It must print `v26` or higher. Install steps for Windows, macOS and Linux are in [README section 4](../README.md#4-install-and-run).
- [ ] **Git** and the **GitHub command line, `gh`.** Install `gh` from <https://cli.github.com>. Check with `gh --version`.
- [ ] **Install the project's packages.** From the repository folder:

  ```bash
  npm install
  ```

- [ ] **Sign in to GitHub with `gh`.** The factory reads your ticket through `gh`, so `gh` must be signed in as an account that can read the repository:

  ```bash
  gh auth login
  ```

  Follow the questions (GitHub.com, HTTPS, "Login with a web browser"). Then check:

  ```bash
  gh auth status
  ```

  You want to see `Logged in to github.com`. If it says you are not logged in, run `gh auth login` again.
- [ ] **Get a free Gemini key.** Open <https://aistudio.google.com/apikey> (Google AI Studio), sign in with a Google account, choose **Create API key** (API means application programming interface) and copy the key. The free tier needs no credit card. Treat the key like a password: never paste it into an issue, a chat or a commit.
- [ ] **Create your `.env` file** by copying the example. The copy command depends on your shell:

  | Shell | Command |
  | --- | --- |
  | macOS, Linux, Git Bash | `cp .env.example .env` |
  | Windows PowerShell | `Copy-Item .env.example .env` |
  | Windows Command Prompt | `copy .env.example .env` |

- [ ] **Put your key in `.env`.** The factory uses the same settings as the app (it has none of its own). Open `.env` in any text editor, leave `LLM_PROVIDER=gemini`, and paste your free Gemini key after `GEMINI_API_KEY=` with no spaces and no quotation marks. `.env` is listed in `.gitignore`, so it is never committed.

  | Setting | Required | Default | Meaning |
  | --- | --- | --- | --- |
  | `LLM_PROVIDER` | no | `gemini` | Which company's model edits the code: `gemini` (free key), `openai` or `anthropic` (Claude), both of which need prepaid API (application programming interface) credits, or `ollama` (offline, but small models rarely edit code well). |
  | `GEMINI_API_KEY`, `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` | **yes**, the one for your provider | none | If it is empty, the factory stops with a message before doing anything. |
  | `LLM_MODEL` | no | the provider's default (`gemini-3.5-flash-lite` for Gemini) | The model name. Google changes which models are free, so if you get a "not found" error pick a current free model in Google AI Studio and set it here. |

  The factory never needs `EMBED_PROVIDER`: it makes no embeddings. (With `LLM_PROVIDER=anthropic` the settings loader still insists on it, because the app needs it; set it as in the README.)

### Confirm the setup without running the factory

These commands are safe: they use no key and make no model calls.

```bash
npm run verify
gh auth status
gh issue list
```

- `npm run verify` runs the same four checks the factory uses on its result (typecheck, lint, test, build). On a fresh clone it should finish with no `verify failed at:` message. If it does fail, fix that first: the factory would fail the same way.
- `gh auth status` should say you are logged in.
- `gh issue list` should print the repository's open issues (an empty list is fine). If it prints an error, the factory could not read tickets either. Run it from inside the repository folder: `gh` finds the repository from the folder's git settings.

Do **not** run `npm run factory` just to test your setup. It reads a real issue, creates a branch and calls your provider, which spends part of your free quota (or prepaid credits).

## 2. Writing a ticket

### The form is gone

The issue form (`.github/ISSUE_TEMPLATE/factory-feature.yml`) was removed when the factory moved to plain-language tickets. Milestone 1 still needs its own layout, so write the issue by hand: open **Issues → New issue**, give it a title, and type the sections below as headings that start with `### `, for example `### Summary`. Note the issue number in the page title (`#12` means the number is 12). You give this number to the factory. Milestone 1 does not look at labels.

### Who may write a ticket

Only the repository **owner**, an organization **member** or a **collaborator** (someone the owner invited). GitHub records this on every issue as the author's "association". The factory reads it and rejects anything else.

Why: the acceptance test in a ticket is real code, and the factory runs it on *your* computer. If anyone on the internet could file a ticket, they could make your computer run their code. If you are working in your own copy of the repository, your own issues count as written by the owner, so this is not in your way.

### The sections

The factory looks for these headings. GitHub writes them as `### Heading` when the form is submitted, so do not rename them. The first four must be filled in.

| Section | Required | What to write |
| --- | --- | --- |
| **Summary** | yes | One or two plain sentences: what is the feature and who is it for? |
| **Usage example** | yes | Exactly how someone would use it: a command, an HTTP request, or a click path. |
| **Acceptance criteria** | yes | Lines that start with `Given`, `When` and `Then` (Given a starting situation, When something happens, Then this result is expected). All three words must each begin a line. Do not put `-` or `*` in front of them. |
| **Acceptance test (Vitest code)** | yes | A complete test file. It must contain at least one `it(` or `test(` call. It is saved as `test/acceptance/issue-N.test.ts` and then **locked**: the model may not edit it. |
| **Files hint** | no | Files the change most likely touches, separated by commas or new lines, for example `src/server.ts`. Helps the factory show the model the right files. |
| **Out of scope** | no | Things the model must *not* do. Short and concrete. |
| **Dependencies** | no | A checkbox. In milestone 1 it changes nothing (see [Known limits](#known-limits-of-milestone-1)). |

Tips for the acceptance test:

- It is the real specification. The model sees it, and the `test` gate runs it. Make it **fail today** (run it yourself before filing) and pass only when the feature exists.
- Because the file lives in `test/acceptance/`, import the app with `../../src/...`, for example `import { createAppServer } from "../../src/server.ts";`. Imports end in `.ts`.
- Use only `it(...)` or `test(...)` directly. `it.each(...)` is not recognised by the ticket check.
- Never start a line inside the test with `### `: the ticket reader would take it for a new section heading.
- Wrap the code in a fenced block (three backticks) as the example below shows. The fence is removed before the file is saved.
- Tests must work offline. Never call a real model or the real internet.

### A complete worked example

The feature: a **health check**. A small web address that says "the app is running", useful for any tool that wants to know whether the bakery assistant is up. Section by section, this is what you would type into the form:

````markdown
### Summary

As the person running the Moonbeam Bakery Assistant, I want a health check address so that I can quickly see whether the web server is running without asking a question.

### Usage example

```text
curl http://127.0.0.1:2253/api/health
{"status":"ok"}
```

### Acceptance criteria

Given the web server is running
When I send a GET request to /api/health
Then I receive status 200 and the JSON body {"status":"ok"}

Given the web server is running
When I send a POST request to /api/health
Then I receive status 405 because only GET is allowed

### Acceptance test (Vitest code)

```typescript
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it } from "vitest";
import { loadSettings } from "../../src/config.ts";
import { createAppServer } from "../../src/server.ts";

const server = createAppServer(loadSettings({}));
let baseUrl = "";

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
  server.close();
});

it("GET /api/health says the app is running", async () => {
  const response = await fetch(`${baseUrl}/api/health`);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ status: "ok" });
});

it("POST /api/health is not allowed", async () => {
  const response = await fetch(`${baseUrl}/api/health`, { method: "POST" });
  expect(response.status).toBe(405);
});
```

### Files hint

src/server.ts

### Out of scope

Do not change the chat page, the answer logic or any existing test. No new dependencies.

### Dependencies

- [ ] Allow adding new dependencies (otherwise a ticket that needs one is handed back to a human)
````

Why this ticket is good:

- It is **small**: one new address in one file. Milestone 1 gets exactly one attempt, so small tickets succeed far more often than big ones.
- The test **fails today**: `/api/health` does not exist, so the server answers `404 Not found` and both tests fail. The same test passes once the address exists. (`listen(0, ...)` asks the operating system for a free port, so the test never clashes with a running app, and `loadSettings({})` needs no environment variables.)
- It follows every ticket check in `factory/ticket.ts`: the author is trusted, all seven headings are present, the criteria have `Given`, `When` and `Then` lines, and the test contains `it(`. A test in the repository (`test/factory-guide.test.ts`) feeds this exact example through the ticket reader on every run of `npm test`, so this guide cannot drift away from the code.

In the form you type the text *under* each heading into that heading's box; GitHub adds the `###` headings for you. Leave the Dependencies box unticked.

## 3. Running the factory and reading the result

From the repository folder (the same folder that contains `package.json`):

```bash
npm run factory -- 12
```

Replace `12` with your issue number. The two dashes `--` are required: they tell `npm` that what follows belongs to the factory. The command works the same on Windows, macOS and Linux. It reads `.env` automatically.

### What happens, in order

1. Reads your key. (Stops at once if the key for your `LLM_PROVIDER` is empty.)
2. Reads the issue with `gh issue view`.
3. Checks the ticket. A bad ticket stops here, before any branch is made.
4. Makes the worktree `.factory/worktrees/issue-12` on a new branch `factory/issue-12`.
5. Saves your acceptance test as `test/acceptance/issue-12.test.ts` there, formats it and commits it ("Lock acceptance test for issue #12").
6. Picks repository files for the model: `AGENTS.md`, your files hint, then source and test files that share words with your ticket (about 24,000 tokens of text at most; a token is a small piece of a word).
7. Makes **one** call to your provider (Gemini by default) and reads its answer as edits.
8. Applies the edits, all or nothing.
9. Runs the gates in order and stops at the first failure: `guard` (did the model only change allowed files?), then `typecheck`, `lint`, `test`, `build`.
10. Prints a summary.

The model may change files under `src/` and add **new** test files under `test/`. Everything else is refused: existing tests, `test/acceptance/`, `package.json`, `factory/`, `docs/`, `bakery-docs/`, `.github/`, configuration files. Deleting or renaming files is also refused.

### Reading the summary

The summary always starts with `Factory result for issue #N:` followed by a status in capital letters. The exit code is `0` for `PASSED`, `1` for every other status, and `2` if you forgot the issue number. (The layout below shows the shape; times and file names will differ.)

**Success: `PASSED`**

```text
Factory result for issue #12: PASSED

All gates passed. Review the change, then commit it yourself.

Changed files:
  src/server.ts

Gates:
  pass  guard (9 ms)
  pass  typecheck (4120 ms)
  pass  lint (610 ms)
  pass  test (5230 ms)
  pass  build (3980 ms)

Worktree: .../.factory/worktrees/issue-12

Event log: .../.factory/runs/issue-12/events.jsonl
```

Nothing is committed for you. Go to [section 4](#4-after-the-run-inspect-check-open-a-pull-request-clean-up).

**`TICKET-REJECTED`**: the ticket was not accepted. Nothing was created. The message lists every problem:

```text
Factory result for issue #12: TICKET-REJECTED

Issue #12 is not a complete ticket:
  - Acceptance criteria need Given, When and Then lines
```

Fix the issue on GitHub (edit its text) and run again. See [section 5](#5-troubleshooting).

**`EDITS-REJECTED`**: the model's answer could not be used, so **nothing was changed**. The worktree exists but holds only your locked test:

```text
Factory result for issue #12: EDITS-REJECTED

The model's edits were not applied (nothing was changed):
  - package.json: protected path (only src/** and new files under test/ may change)
```

Typical reasons: the model tried a protected file, its "search" text did not match the file exactly once (`SEARCH text not found`, `SEARCH text matches more than once`), it tried to create a file that already exists, or its answer had no edit blocks at all (reported as `(answer):`).

**`GATES-FAILED`**: the edits were applied but a check failed. The message names the gate and shows the last 30 lines of its output (at most 3,000 characters). The gates after it did not run:

```text
Factory result for issue #12: GATES-FAILED

Gate "typecheck" failed:
src/server.ts(41,3): error TS2322: ...

Changed files:
  src/server.ts

Gates:
  pass  guard (9 ms)
  FAIL  typecheck (4120 ms)
```

The worktree keeps the failed attempt so you can look at it.

**An error message and no summary.** Some problems are not a "result" but an error printed on its own, and the exit code is `1`: a missing or rejected key, no network, `gh` not signed in, a rate limit, or a worktree left over from an earlier run. Examples are in [section 5](#5-troubleshooting).

### The agent's own output: `<stage>.<program>.log`

Next to the event log, each stage keeps everything its agent program (for example Gemini CLI, the command-line interface for Gemini) printed, standard output and standard error, in `.factory/runs/issue-12/<stage>.gemini.log`. Anything shaped like an API (application programming interface) key is replaced with `[redacted]` before it is saved. In GitHub Actions the whole folder is uploaded as the run's `factory-issue-<number>` artifact, so download that to read the file.

When a stage fails or times out, the last 60 lines are also printed in the Actions log, and the last 20 are in a collapsed "Last lines of the agent output" block in the issue comment. If the program printed token counts or tool calls before it was stopped, the failure message says so (tokens so far, and the last tool call seen).

### The event log: `events.jsonl`

Every run appends to one file per issue:

```text
.factory/runs/issue-12/events.jsonl
```

That is `.factory/runs/issue-<issue number>/events.jsonl`, inside the repository folder. `.factory/` is listed in `.gitignore`, so it is never committed. The file is in *JSON Lines* format: **one JSON object per line**, easy to read with any text editor. Running the same issue again **adds** to the file; it is not emptied. Every line has a `time` and a `type`:

| `type` | Extra fields | Meaning |
| --- | --- | --- |
| `run.started` | `issue`, `model` | The run began. |
| `ticket.rejected` | `problems` | The ticket failed the checks; the problems are joined with `;`. |
| `ticket.accepted` | `title` | The ticket is complete. |
| `worktree.created` | `branch` | The branch `factory/issue-N` and its worktree exist. |
| `context.picked` | `files` | Which repository files were shown to the model (comma-separated). |
| `context.skipped` | `path`, `reason` | A file was not shown to the model, for example a path in the **Files hint** that git does not track. |
| `model.called` | `promptTokens`, `completionTokens`, `latencyMs`, `messages` | One model call finished. |
| `edit.refused` | `path`, `reason` | One edit was refused. |
| `edits.applied` | `files` | The edits were written. |
| `gate.passed` | `gate`, `exitCode`, `durationMs` | A gate passed. |
| `gate.failed` | `gate`, `exitCode`, `durationMs`, `error` | A gate failed; `error` holds the last lines of its output. |
| `run.finished` | `status` | Last line of a normal run: `passed`, `ticket-rejected`, `edits-rejected` or `gates-failed`. |

Example lines (shape only):

```json
{"time":"2026-12-12T18:44:03.120Z","type":"run.started","issue":12,"model":"gemini-3.5-flash-lite"}
{"time":"2026-12-12T18:44:09.481Z","type":"model.called","promptTokens":5210,"completionTokens":344,"latencyMs":6102,"messages":2}
{"time":"2026-12-12T18:44:41.002Z","type":"gate.failed","gate":"typecheck","exitCode":2,"durationMs":8120,"error":"src/answer.ts(41,3): error TS2322: ..."}
```

A run that stops with a plain error message (no summary) has **no** `run.finished` line: the last line shows how far it got. The key is never written to this file.

### Tracing spans

The same run is also recorded as OpenTelemetry *spans* (timed steps, see [README section 7](../README.md#7-seeing-inside-tracing)). By default they are silent. To print them in the terminal, set this in `.env` (or in your shell) before running:

```text
OTEL_TRACES_EXPORTER=console
```

Spans print when they finish, so children appear before their parent. The names are:

| Span | Covers |
| --- | --- |
| `factory.run` | The whole run. Attributes: `session.id` (`issue-12`) and `factory.issue`. |
| `factory.ticket.parse` | Reading and checking the ticket. |
| `factory.attempt` | The single attempt (`factory.attempt` = 1). |
| `chat <model>` | The model call, with `gen_ai.request.model` and the token counts. |
| `factory.edits.apply` | Reading and applying the edits; refused edits appear as `edit.refused` events on it. |
| `factory.gate` | One per gate, with `gate.name`, `gate.exit_code` and, on failure, `gate.first_error`. |

The events from `events.jsonl` are also attached to the span that was active. The prompt and the model's answer are recorded on the `chat` span only if you set `TRACE_CONTENT=true`; they are left out otherwise. Keys and environment variables are never recorded.

## 4. After the run: inspect, check, open a pull request, clean up

The result sits in a worktree, not in your normal folder:

| Thing | Where |
| --- | --- |
| Worktree folder | `.factory/worktrees/issue-12` |
| Branch | `factory/issue-12` |
| Event log | `.factory/runs/issue-12/events.jsonl` |

All commands below are written for the repository folder and work in PowerShell, Command Prompt, Git Bash, macOS and Linux unless a table says otherwise.

### Look at the changes

```bash
cd .factory/worktrees/issue-12
git status
git diff
```

`git diff` shows the model's edits to existing files. New files appear under `git status` as untracked: open them in your editor. Your locked acceptance test is already committed on the branch, so it does not show as a change. Read every change. You are the reviewer; the gates only prove the code compiles, is tidy and passes the tests.

You can also open the folder in your editor (`code .factory/worktrees/issue-12`).

### Run the checks there yourself

Still inside the worktree folder:

```bash
npm run verify
```

This is the same four checks the factory ran. To run only the acceptance test:

```bash
npx vitest run test/acceptance/issue-12.test.ts
```

The worktree borrows your `node_modules` folder through a link, so there is no need for `npm install` there.

### Open a pull request yourself

Milestone 1 never opens one. If you are happy with the change, do it with `git` and `gh`, still inside the worktree folder. Add the changed files **by name** (the list the factory printed under `Changed files:`), not with `git add -A`. On macOS and Linux the worktree's `node_modules` link would otherwise be added as well.

```bash
git add src/server.ts
git status
git commit -m "Add /api/health"
git push -u origin factory/issue-12
gh pr create --title "Add /api/health" --body "Closes #12. Written by the software factory and reviewed by me. Verified with npm run verify."
```

Replace `src/server.ts` with the real file names. Check `git status` shows only files you expect before you commit. `Closes #12` makes GitHub close the issue when the pull request is merged. Then wait for the checks on GitHub (continuous integration, or CI: the same checks, run automatically on three operating systems) and ask for a review as usual. Keep pull requests small and say in the description what you verified.

If something is wrong, edit the files in the worktree yourself, run `npm run verify` again, and commit. You may also throw the attempt away and write a better ticket (next).

### Clean up

Do this from the **main repository folder**, not from inside the worktree (`cd` back first). Replace `12` with your number.

Remove the worktree and its branch:

```bash
git worktree remove --force ".factory/worktrees/issue-12"
git branch -D factory/issue-12
```

`git branch -D` deletes the branch even if it was never merged, so use it only when you are sure you do not need the work. After a pull request has been merged, `git branch -d factory/issue-12` is the gentler version, and you can also delete the branch on GitHub from the pull request page.

Remove the event log folder (optional; it is only a record):

| Shell | Command |
| --- | --- |
| macOS, Linux, Git Bash | `rm -rf .factory/runs/issue-12` |
| Windows PowerShell | `Remove-Item -Recurse -Force .factory\runs\issue-12` |
| Windows Command Prompt | `rmdir /s /q .factory\runs\issue-12` |

If the worktree folder was deleted by hand, `git worktree prune` makes git forget it. To see all worktrees, run `git worktree list`.

## 5. Troubleshooting

Match what you see in the terminal to the heading.

### "timed out after N minutes and was stopped"

```text
Stage "implement" failed: The gemini program timed out after 15 minutes and was stopped.
```

The agent program ran longer than the stage's `x-timeout-minutes` (15 when not written), so the factory killed it and everything it started. Usually the agent is stuck in a loop or reading too much. Run again; if it repeats, make the ticket smaller or raise `x-timeout-minutes` for that stage in `factory/factory.yaml`.

### "implement used 1,200,000 input tokens, budget 400,000."

The stage read more text than its `x-token-budget` allows (see [Token budgets](#token-budgets-limits-and-the-table-in-the-comment)). The check is called `token-budget`, the stage is not tried again, and no pull request is opened. A smaller ticket or a narrower "Files hint" usually fixes it. Raise the budget only if the token table shows a normal run needing more.

### "Quota reached on gemini-... Try again later or use a key from another Google Cloud project."

The free tier's limit (for example "input tokens per minute, limit 250,000") was reached. Wait a few minutes (per-minute limits) or until midnight Pacific time (daily limits) and comment `/factory`, or put a key from another Google Cloud project into the `FACTORY_GEMINI_API_KEY` secret. The automatic retry on `main` will try again without counting this run.

### Model unavailable: "Gemini was unavailable (503) for models ..."

```text
Gemini was unavailable (503) for models gemini-3.5-flash-lite and gemini-3.8-flash; try again later.
```

Google's side is overloaded (HTTP 503, "service unavailable"), not the factory. Gemini CLI keeps retrying on its own, so the factory stops it after 3 failed calls instead of waiting for the stage's time limit. Each stage in `factory/factory.yaml` has an `x-fallback-model`: the factory then runs that stage once more on the backup model, with a fresh time limit. The token table in the issue comment has a **Model** column showing which model each stage used, and the event log has a `model.fallback` line. If the backup is down too (or none is set), the stage fails with the message above, the run is **not counted** as an automatic try, and the next push to `main` or a `/factory` comment tries again. The backup models are on Google's free tier ([pricing](https://ai.google.dev/gemini-api/docs/pricing)); check that page if a backup stops working.

### `TICKET-REJECTED`: "Issue author is ..."

```text
Issue author is "CONTRIBUTOR": only the repository owner or collaborators may write tickets, because the acceptance test in a ticket runs as code on this computer
```

The issue was filed by someone who is not the owner, a member or a collaborator (the word in quotation marks is GitHub's label for them, such as `CONTRIBUTOR` or `NONE`). Editing the issue does not change who wrote it. Ask the repository owner to invite the author as a collaborator, or have a trusted person file a new ticket.

### `TICKET-REJECTED`: "Missing section ..."

```text
- Missing section "Out of scope"
```

The issue body does not contain that `### Heading`. This happens when an issue is not made with the form (for example it was created with a blank issue) or when a heading was renamed or deleted. Create a new issue from **Factory feature request**, or edit the text so the heading is back exactly as written in the table in section 2. Optional sections still need their heading; leaving the box empty is fine (GitHub then writes `_No response_`).

### `TICKET-REJECTED`: empty section, or no Given/When/Then, or no `it(`

| Message | What to do |
| --- | --- |
| `Summary is empty`, `Usage example is empty`, `Acceptance criteria are empty`, `Acceptance test is empty` | Fill that box in. |
| `Acceptance criteria need Given, When and Then lines` | Make sure a line begins with `Given`, one with `When` and one with `Then`. Bullet marks such as `- Given` do not count because the line must *start* with the word. |
| `Acceptance test has no it(...) or test(...) block` | Add at least one `it("...", () => { ... })` or `test(...)`. `it.each(` and `describe(` alone do not count. |

Several problems are reported together, so you can fix them all before running again.

### `EDITS-REJECTED`

Read the reasons under `The model's edits were not applied`:

| Reason | Meaning and fix |
| --- | --- |
| `protected path (only src/** and new files under test/ may change)` | The model wanted to change something it may not (`package.json`, `docs/`, `factory/` ...). If the ticket truly needs such a change, make that part by hand in the worktree, or split the ticket. |
| `existing test files are protected`, `locked acceptance tests cannot be edited` | The model tried to change a test instead of the code. Run again, and make the acceptance test clearer. |
| `SEARCH text not found` / `SEARCH text matches more than once` | The model quoted the file wrongly (one character off is enough). Nothing is retried in milestone 1: run again, and put the file in the **Files hint** so the model sees the real text. |
| `file already exists; use SEARCH text to change it`, `file does not exist` | The model confused new and existing files. Run again. |
| `(answer): The model's answer contains no SEARCH/REPLACE blocks.` | The model answered in prose or the answer was empty. Run again. |
| `unsafe characters in the path`, `path must be a clean relative path inside the repository` | The model invented an odd file name. Run again. |

All edits are applied together or not at all, so one refused edit means no changes. Before you run again, clean up the leftover worktree (see [Worktree or branch already exists](#worktree-or-branch-already-exists)). A model is not deterministic: a second run can succeed where the first failed. If it keeps failing, make the ticket smaller or the test clearer.

### `GATES-FAILED`

The message names the gate:

| Gate | What it means |
| --- | --- |
| `guard` | The final diff touched a protected file, or deleted or renamed a file. The message lists them. |
| `typecheck` | The code has type errors (`npm run typecheck`). |
| `lint` | Style or correctness problems found by Biome (`npm run lint`). In the worktree, `npm run format` fixes formatting. |
| `test` | A test failed, probably your acceptance test (`npm run test:unit`). Read the output: the model's code did not do what the test expects. Check that your **test** is right. |
| `build` | The program does not compile (`npm run build`). |

Steps: open the worktree (section 4), run the failing command yourself (for example `npm run typecheck`), and read the full output. The summary only keeps the last 30 lines. `events.jsonl` has the same text in the `error` field. You can fix a small mistake yourself in the worktree and continue with the pull request steps. Milestone 2 will feed failures back to the model automatically; milestone 1 does not.

### Missing or invalid key

- **Empty key:** `GEMINI_API_KEY is not set. Get a free key at https://aistudio.google.com/apikey ...` (or `OPENAI_API_KEY is not set` / `ANTHROPIC_API_KEY is not set` with those providers). Create `.env`, put the key after the name and save. The check happens first, so nothing was created.
- **Wrong key:** `Gemini did not accept the API key. Check GEMINI_API_KEY in .env ...` (the same wording for OpenAI and Claude). Make a new key and paste it again, with no spaces or quotation marks.
- **No credits (OpenAI and Claude):** `Your OpenAI account has no credits left` or `Your Anthropic account has no credits left`. Add prepaid credits in the provider's billing page, or switch to Gemini.
- **Unknown model:** the provider's own error, for example `Gemini returned an error: models/... is not found`. The model name is wrong or no longer offered. Pick a current one and set `LLM_MODEL`.
- **No connection:** `Cannot reach Gemini. Check your internet connection ...`. A cloud call that takes longer than 3 minutes is stopped with the same message.

### Gemini free-tier limits (HTTP 429)

The free tier allows only a few requests per minute and per day. When Gemini says "too many requests" you see:

```text
Gemini says too many requests were sent. Wait a minute and try again.
```

What the code does: **nothing more**. Milestone 1 makes one call and does not retry, so the run stops with this message and exit code `1`. What you do: wait a minute and run again (if the daily limit is used up, wait until the next day, or try another `LLM_MODEL`). Because the worktree was already created before the model call, **clean it up first** (next heading). Other provider errors print the provider's own message, for example `Gemini returned an error: ...`.

### `gh` not installed or not signed in

```text
Could not read issue #12 with the GitHub command line (gh): ... Is gh installed and are you signed in (gh auth login)?
```

Check `gh --version` and `gh auth status`, run `gh auth login` if needed, and make sure `gh issue view 12` works from the repository folder. The same message appears if the issue number does not exist or you have no access to the repository. This stops the run before any branch is made.

### `gemini exited with code 55`: "not running in a trusted directory"

| Message | What to do |
| --- | --- |
| `Gemini CLI is not running in a trusted directory` | Update to the latest `main`: the runtime now sets `GEMINI_CLI_TRUST_WORKSPACE=true` for the Gemini program (its documented headless setting) so it trusts the throwaway worktree. |

### `Command failed: git ... add -A -- . :!node_modules`: "The following paths are ignored"

| Message | What to do |
| --- | --- |
| `The following paths are ignored by one of your .gitignore files: node_modules` | Update to the latest `main`: the runtime used to name the ignored `node_modules` folder when staging a stage's changes, which makes git fail. It now stages everything and unstages `node_modules`. Comment `/factory` on the issue to try again. |

### Worktree or branch already exists

```text
.../.factory/worktrees/issue-12 already exists from an earlier run. Remove it first: git worktree remove --force ".factory/worktrees/issue-12" && git branch -D factory/issue-12
```

An earlier run for the same issue number left its folder behind (this is deliberate: the factory never overwrites your work). If you want nothing from it, run the two commands from the message (they are also in section 4's *Clean up*), then run the factory again. If the worktree is gone but the branch is not, git reports `a branch named 'factory/issue-12' already exists`: run `git branch -D factory/issue-12`. If you want to keep the old result, rename the branch (`git branch -m factory/issue-12 keep-issue-12`) after removing the worktree, or finish and merge it first.

### Known limits of milestone 1

These are not mistakes on your side:

- **One attempt.** No self-repair, no retry on a rate limit or a refused edit.
- **No pull request, no label watching.** You open the pull request. Adding a `factory` label does nothing yet.
- **The Dependencies checkbox changes nothing.** The model is told not to add dependencies and may not edit `package.json` either way, so a ticket that needs a new package must be done by a person.
- **Every run needs a clean slate.** Remove the old worktree and branch before running the same issue again.
- **The model sees only some files**: `AGENTS.md`, your files hint and the best-matching files within a size limit. Name the important files in **Files hint**. Only files that git tracks can be shown, so a brand-new file that is not yet added to git is skipped (the events file records a `context.skipped` entry).

For the design behind all this (why one attempt, why the guard, why Gemini) read [`design/factory.md`](design/factory.md).
