# The software factory: a student guide

## Start here: build a feature by adding a label

This is the way to use the factory. You write an ordinary GitHub issue, add one label, and GitHub Actions (GitHub's built-in automatic runner) does the rest. There is no form and nothing to install on your computer.

**One-time setup (the owner of the repository does this once):**

1. Add your Gemini key as a repository secret: **Settings → Secrets and variables → Actions → New repository secret**, name `GEMINI_API_KEY`. (`ANTHROPIC_API_KEY` and `OPENAI_API_KEY` are optional and only used if `factory/factory.yaml` points a worker at that provider.)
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
   - **Needs more detail:** the factory's triage step (a first read of the ticket) lists exactly what is missing. Edit the issue and the factory runs again by itself (see below). Nothing was built and no pull request was opened.
   - **Checks failed:** the comment names the check and what went wrong. No pull request is opened. The run's event log, attached to the run on the Actions page (artifact `factory-issue-N`), has the details.

## Status labels

A label is a coloured tag on an issue. The factory uses four. You add `factory` yourself; the workflow sets one of the three `factory: ...` labels after every run and removes the other two, so an issue never carries two of them.

| Label | Who sets it | What it means | What the owner does next |
| ----- | ----------- | ------------- | ------------------------ |
| `factory` | A person with write access (the owner, a member or a collaborator) | "Build this issue." Adding it starts a run. It stays on the issue, and the retry rules below look for it. | Add it once the ticket is written. |
| `factory: done` | The workflow, when a draft pull request was opened | The factory built the feature and its own checks passed. | Read the draft pull request and its automatic checks, then merge it yourself if you agree. |
| `factory: needs info` | The workflow, when the factory's first read (triage) handed the ticket back, the checks still failed after the second try (this includes a branch that changed files the factory may not touch), or the ticket was rejected (for example its author is not trusted) | A ticket or model problem: something is missing or unclear, or the model could not make the checks pass. | Read the issue comment, then **edit the issue** (the factory runs again by itself) or comment `/factory` to try again unchanged. |
| `factory: failed` | The workflow, when the factory stopped with an error (a stage crashed, for example the agent program could not start or errored; the factory files could not be run; or the job died before it could report) | A factory or infrastructure problem, not a ticket problem. Often a bug that a later change to `main` fixes. | Nothing at first: every push to `main` retries the issue automatically (up to 3 times). After that, fix the cause and comment `/factory`. |

The status comes from the runtime's result (`RunStatus` in `factory-runtime/run.ts`), which it writes to `.factory/runs/issue-N/result.json`; the mapping is `statusLabel()` in `factory-runtime/report.ts`. If the runtime wrote no result at all, or a built branch could not be pushed as a pull request, the label is `factory: failed`. The workflow creates the three status labels if they are missing.

## When the factory runs, and how it retries

| What happens | Who may do it | What starts | Limits |
| ------------ | ------------- | ----------- | ------ |
| The `factory` label is added to an issue | People with write access (GitHub allows nobody else to add labels) | A run | The runtime also refuses a ticket whose author is not the owner, a member or a collaborator |
| The issue is edited while it has both `factory` and `factory: needs info` | The issue's author if trusted (owner, member or collaborator), or someone with triage access or more. Bots never count | A run | Resets the automatic count |
| A push to `main` (a merged pull request) while the issue is open with `factory` and `factory: failed` | Nobody has to act: `factory-retry.yml` does it | A run, started by `workflow_dispatch` on `main` so it uses the newest code | At most **3** automatic tries per issue. Skipped when the last run already used this `main` commit. After the third, the factory comments once that it is waiting for the owner and stops |
| A comment that is exactly `/factory` (surrounding spaces and blank lines are ignored) on an issue that has the `factory` label | The owner, members and collaborators. Not on pull requests | A run. The factory reacts to the comment with 👀 so you know it was picked up | Resets the automatic count |
| The **Run workflow** button (Actions tab, *Factory*, *Run workflow*, type the issue number) | People with write access | A run | Leave *auto_attempt* at 0. Resets the count |
| A model call inside a run fails with a rate limit (HTTP, Hypertext Transfer Protocol, status 429) or a network error | Automatic, inside the run | The same call again, after waiting 5 seconds, then 20 seconds | At most 2 extra tries per call (`retryTemporary` in `factory-runtime/harness.ts`). Other errors, such as a wrong key, are not retried |

How the counting works. Every comment the factory writes ends with a hidden marker (an HTML comment that GitHub does not show): `<!-- factory-run auto=N main=<commit> -->`. `N` is the number of automatic tries since a person last started the factory, and `<commit>` is the `main` commit that run used. When `main` changes, `factory-retry.yml` reads the newest marker on each failed issue: the same commit means skip, `N` of 3 means stop and ask the owner, otherwise it starts try `N+1`. Only comments written by the `github-actions[bot]` account count, so a pasted marker is ignored. A run you start yourself (label, edit, `/factory` or the button) writes `auto=0`, which is the manual retry that resets the count.

Runs for the same issue never overlap: they queue (`concurrency` group `factory-issue-N`, nothing is cancelled). Issue and comment text is only ever compared by `factory-runtime/trigger.ts`, never pasted into a shell command, so a hostile issue cannot run commands in the workflow.

If the branch `factory/issue-N` already exists from an earlier run, delete it on GitHub first.

## The GitHub workflows and how they connect

A workflow is a file in `.github/workflows/` that tells GitHub Actions when to run which jobs. There are three. A **job** is a group of steps on one machine; **permissions** are what the job's built-in token (`GITHUB_TOKEN`) may do; a **secret** is a value stored in the repository settings and given to a job only when it needs it.

```mermaid
flowchart TD
  issue["Issue + label 'factory'"] --> factory["factory.yml<br/>gate job, then build job"]
  edit["Issue edited (needs info)"] --> factory
  comment["Comment /factory"] --> factory
  button["Run workflow button"] --> factory
  factory -->|"push factory/issue-N"| branch["Branch"]
  branch --> pr["Draft pull request"]
  factory -->|"gh workflow run ci.yml (workflow_dispatch)"| ci["ci.yml checks on the branch"]
  ci --> pr
  factory --> note["Issue comment + hidden marker"]
  factory --> status["Status label: done / needs info / failed"]
  main["Push to main"] --> retry["factory-retry.yml"]
  retry -->|"failed issues, max 3 tries, workflow_dispatch"| factory
  main --> cimain["ci.yml on main"]
  status -.->|"factory: failed"| retry
  status -.->|"factory: needs info"| edit
```

### `ci.yml` (name: CI): the checks

- **Starts:** every pull request, every push to `main`, and `workflow_dispatch` (started by `factory.yml` on the factory's branch, because pull requests opened with the built-in token do not start `pull_request` workflows).
- **Jobs:** `check` (install with `npm ci`, then typecheck, lint, unit tests and build, on Ubuntu, Windows and macOS); `browser` (the Playwright browser test and screenshots on the three systems); `screenshots-comment` (same-repository pull requests only: publishes the pictures to the `screenshots` branch and keeps one comment on the pull request up to date); `gitleaks` (scans the whole history for secrets).
- **Permissions:** read-only (`contents: read`) for the workflow; only `screenshots-comment` gets `contents: write` and `pull-requests: write`.
- **Secrets:** `GEMINI_API_KEY`, only in the browser test step, and only when the run was *not* started by hand (`workflow_dispatch`), so the model-written factory branch never sees the key. Without it the test uses the fake Gemini.
- **Starts no other workflow.**

### `factory.yml` (name: Factory): build an issue

- **Starts:** the label added (`issues: labeled`), an issue edited (`issues: edited`), a comment created (`issue_comment: created`), and `workflow_dispatch` with an `issue` number (the button, and `factory-retry.yml`).
- **Job `gate`:** decides whether the event should start a run, using `factory-runtime/trigger.ts`. It is skipped at once unless the event is the button or the issue already has the `factory` label (and, for comments, the text contains `/factory`), so strangers cannot use up runners. For a `/factory` comment it adds the 👀 reaction. Permissions: `contents: read`, `issues: write`. Its outputs (start or not, the issue number, the automatic try count) feed the next job.
- **Job `build`:** runs only if the gate said yes, on a fresh GitHub-hosted Ubuntu machine (the sandbox), at most 60 minutes. Steps: check out and install, install the Gemini agent program, **Run the factory** (`node factory-runtime/run.ts N`), upload the event log as an artifact, **push the branch** `factory/issue-N` and open a **draft pull request** ("Closes #N") when the runtime says every check passed, **start `ci.yml`** on that branch, **comment on the issue** (with the pull request link and the hidden marker), and **set the status label**. The last three steps run even when the factory failed, so the issue always gets an answer.
- **Permissions (build job):** `contents: write` (push the branch), `pull-requests: write`, `issues: write` (comment and labels) and `actions: write` (start CI). Nothing else. The workflow itself grants none.
- **Secrets:** `GEMINI_API_KEY` (needed), `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` (optional, only if `factory/factory.yaml` points a worker at them), given to the "Run the factory" step only.
- **Starts:** `ci.yml` on the factory's branch. Runs for one issue queue one after another.

### `factory-retry.yml` (name: Factory retry): try again when `main` changes

- **Starts:** every push to `main`.
- **Job `retry`:** lists open issues that have both `factory` and `factory: failed`, asks `factory-runtime/retry.ts` for each one whether to run, skip or wait (see the table above), and for "run" starts `factory.yml` on `main` with `workflow_dispatch` (`gh workflow run factory.yml -f issue=N -f auto_attempt=K`). For "wait" it posts the "waiting for the owner" comment once.
- **Permissions:** `contents: read`, `issues: write`, `actions: write` (to start `factory.yml`).
- **Secrets:** none (it only uses the built-in token). Two quick pushes queue behind each other (`concurrency` group `factory-retry`).

## Repository settings the factory needs

The owner does these once (the label commands use `gh`, the GitHub command line, signed in):

1. **Secret:** *Settings → Secrets and variables → Actions → New repository secret*, name `GEMINI_API_KEY`. Optional: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`.
2. **Pull requests from Actions:** *Settings → Actions → General → Workflow permissions*, tick **Allow GitHub Actions to create and approve pull requests**. Without it the factory cannot open its draft pull request.
3. **Labels:**

   ```
   gh label create factory --description "Build this issue with the software factory" --color 5319e7
   gh label create "factory: done" --description "The factory opened a draft pull request" --color 0e8a16
   gh label create "factory: needs info" --description "The ticket needs more detail, or the checks failed" --color fbca04
   gh label create "factory: failed" --description "The factory stopped with an error" --color d93f0b
   ```

   Only `factory` has to exist before the first run; the workflow creates the three status labels itself if they are missing.

## Why the checks are started by hand on the factory's branch

GitHub does not start other workflows for a pull request opened with the built-in `GITHUB_TOKEN` (a safety rule against endless loops). So the Factory workflow starts the CI workflow on the new branch itself (`gh workflow run ci.yml --ref factory/issue-N`; CI has a `workflow_dispatch` trigger for this). The results appear on the pull request, because they belong to the same commit. Because a model wrote that branch, two safeguards apply: before any pull request is opened the runtime checks every file the whole run changed (only `src/` and new files under `test/` are allowed, never workflow files or configs), and CI runs started this way never receive the Gemini key (the browser test uses the fake model).

### The rest of this guide: milestone 1 on your own computer

The sections below describe milestone 1, the older factory you run on your own computer with `npm run factory -- <issue#>`. It still works, but it is **not** the label flow above, and **the issue form it used is gone**. Milestone 1 reads an issue only if you write it by hand with the section headings described in section 2 (including a block of Vitest test code). The label flow above does not need any of that.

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
