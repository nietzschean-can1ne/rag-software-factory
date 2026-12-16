# Design: the software factory

> **Status of this file: history.** This file records the design of **milestone 1**, the one-shot factory (`npm run factory`, `factory/run.ts`, `agent.ts`, `llm.ts`, `context.ts`, `prompts/system.md`, SEARCH/REPLACE edits, a form-based ticket). **That factory is deleted.** The factory that exists now is described with the Open Factory Spec (a published file-based format for software factories): see [`open-factory.md`](open-factory.md) for the current design and the README, section 11, for how it works. In short: `factory/` holds only spec files (`factory.yaml`, `stages/`, `workers/`); all code is in `factory-runtime/`; **Ollama** (`qwen2.5-coder:14b`) is the only model provider; routing is triage (ready or needs info), then write-tests, implement, handoff; runs happen on the owner's computer through a self-hosted GitHub Actions runner. Decisions below that no longer hold carry a **Superseded** note; the original text is kept as history, so file names such as `factory/gates.ts` now live in `factory-runtime/` (for example `factory-runtime/gates.ts`).

Status: approved in 2026-12 and now historical (see above). Everything marked **(planned)** was designed for milestone 1 and may never be built. Decisions were made by the project owner on 2026-12-12. Model names and free-tier limits change over time; items marked **(verify)** must be checked again before you rely on them.

This file is written for students. Every abbreviation is spelled out the first time it appears, and every decision has its own entry with **Decision**, **Why**, **What we gave up (tradeoff)** and **Alternatives considered**.

## Contents

1. [What the factory is](#1-what-the-factory-is)
2. [The whole flow in one picture](#2-the-whole-flow-in-one-picture)
3. [Inner loop and outer loop](#3-inner-loop-and-outer-loop)
4. [What milestone 1 does, step by step](#4-what-milestone-1-does-step-by-step)
5. [The files in `factory/`](#5-the-files-in-factory)
6. [Decisions](#6-decisions)
7. [Milestone roadmap](#7-milestone-roadmap)
8. [What milestone 1 does not do](#8-what-milestone-1-does-not-do)
9. [Glossary](#9-glossary)

## 1. What the factory is

A **software factory** is a program that turns a written request into a tested code change without a human writing the code.

A student writes a **ticket**: a GitHub **issue** (a request on the repository's GitHub page) filled in with a fixed form. The ticket says what the feature is, shows an example of using it, lists acceptance criteria, and includes, in milestone 1, a ready-made **acceptance test**: test code that fails today and must pass when the feature is done. (The Open Factory rebuild removes that field: tickets are plain language and the factory writes the test; see `open-factory.md`, OF2.) The factory reads the ticket, asks a language model to write the change, and then **checks the change with the same automatic checks a human's change would face**. In the milestone 1 design the finished result is a **pull request** (a proposed change that people review before it joins the main code). In milestone 1 the result is a change sitting in a separate working folder for you to review.

The problem it solves: a language model alone can write code that looks right and is wrong, or "pass" a test by changing the test. The factory wraps the model in rules (what it may edit, what must pass, who defines "done") so its output can be trusted as much as any other contributor's.

## 2. The whole flow in one picture

Steps marked "later" are planned, not built.

```text
 GitHub                                   The student's own computer
 ------                                   --------------------------
 Issue (ticket form)
   |  label "factory" (later: --watch notices it)
   v
 npm run factory -- 12 ------------------> read the issue with gh
                                              |
                                              v
                                            ticket check (Zod)       -- incomplete or untrusted author: stop
                                              |
                                              v
                                            git worktree  .factory/worktrees/issue-12
                                              + lock acceptance test (commit)
                                              |
                                              v
                                            pick context (token budget)
                                              |
                                              v
                                            ONE model call (Gemini)  -- later: up to 3 attempts
                                              |
                                              v
                                            edit applier (SEARCH/REPLACE, path allowlist)
                                              |                      -- any refused edit: nothing written, stop
                                              v
                                            gates, cheapest first, scrubbed environment:
                                              format fix -> guard -> typecheck -> lint -> test -> build
                                              |                      -- first failure stops the run
                                              v
                                            result summary + .factory/runs/issue-12/events.jsonl
                                              |
 pull request  <---------- (later) -----------+
   |
   v
 CI on Linux + gitleaks  (same checks again, independently)
   |
   v
 review by the owner (first few), later auto-merge  -->  main
```

## 3. Inner loop and outer loop

- **Inner loop** (on the student's computer, `factory/run.ts`): edit, run the checks, and if something fails, show the failure to the model and let it repair its work. The design allows at most three attempts. **Milestone 1 does one attempt and never retries.**
- **Outer loop** (on GitHub): ticket, then pull request, then **CI** (continuous integration: checks that GitHub runs automatically on every proposed change), then merge. **Not built yet** apart from the existing CI.

The loops use the same checks on purpose (see D12): the inner loop catches mistakes early and cheaply, and the outer loop confirms the result on a clean machine.

## 4. What milestone 1 does, step by step

Command: `npm run factory -- 12` (12 is the issue number).

1. **Load settings.** The factory reads the same settings as the app: `LLM_PROVIDER`, optional `LLM_MODEL`, and the chosen provider's standard key (`GEMINI_API_KEY`, `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`), which is required. They come from environment variables, usually the gitignored `.env` file.
2. **Read the issue** with `gh api repos/{owner}/{repo}/issues/<number>` (its `author_association` becomes `authorAssociation`; `gh issue view --json` has no such field). The command is started with an argument list, so the issue text can never be interpreted as shell syntax.
3. **Check the ticket** with Zod (a library that checks data has the expected shape). The author must be the owner, a member or a collaborator. All seven form sections must exist; summary, usage example, acceptance criteria and acceptance test must be non-empty; the criteria need lines starting with Given, When and Then; the test needs an `it(...)` or `test(...)` block. Problems are listed together so the writer can fix them in one go.
4. **Create a git worktree** at `.factory/worktrees/issue-12` on a new branch `factory/issue-12`. A worktree is a second working folder of the same repository, so the student's own files are never touched. The existing `node_modules` folder is linked into it instead of reinstalled.
5. **Lock the acceptance test.** The test from the ticket is written to `test/acceptance/issue-12.test.ts`, formatted by Biome (the project's formatter and linter), and committed. The commit is the baseline for the guard.
6. **Pick context.** The model is shown `AGENTS.md`, the files named in the ticket's "Files hint", and then source and test files ranked by how many words they share with the ticket, until a budget of about 24,000 tokens is used (a **token** is a piece of text, roughly four characters). Files that do not fit are skipped. Only files that git tracks in the worktree (listed with `git ls-files`) are considered, so untracked and gitignored files, including anything under `node_modules` or `.factory`, are never read; a hinted path that is not tracked is skipped and recorded as a `context.skipped` event with a reason. Files whose names start with `.env` and paths outside the repository are also never read (a second layer of protection).
7. **Ask the model once** (`factory/agent.ts`, `factory/llm.ts`). The request holds the system prompt (`factory/prompts/system.md`), the ticket, the locked test and the chosen files.
8. **Parse and apply the edits.** The answer must contain SEARCH/REPLACE blocks. Each block names a file, the exact old text and the new text; empty old text creates a new file. All edits are checked first; if any one is refused or does not match exactly once, **nothing is written** and the run stops with the reasons.
9. **Fix step.** `biome check --write` tidies the formatting of the changed files. It is a fix, not a gate.
10. **Run the gates once**, in the worktree, with a scrubbed environment: guard, `typecheck`, `lint`, `test`, `build`. The first failing gate stops the run.
11. **Report.** A summary prints the status, changed files, each gate's result and where the worktree and event log are. The statuses are `passed`, `ticket-rejected`, `edits-rejected` and `gates-failed`. The exit code is 0 only for `passed`. The worktree is left in place for review; the student commits it by hand (milestone 3 will do this automatically).

Everything in steps 2 to 10 is recorded in `.factory/runs/issue-12/events.jsonl` and as tracing spans (decision D18).

## 5. The files in `factory/`

| File | What it owns |
| --- | --- |
| `run.ts` | The whole flow in section 4 (`runFactory`), the result summary, and the command-line entry point. Starts tracing. |
| `ticket.ts` | Reading an issue through `gh`, splitting the Issue Form into sections, the Zod ticket schema, the trusted-author rule. |
| `context.ts` | Choosing which repository files the model sees, within the token budget. |
| `llm.ts` | The only code that talks to the model: the shared settings (`LLM_PROVIDER`, `LLM_MODEL`, the standard keys) and one call through the provider code in `src/providers/`, with that code's friendly errors. |
| `agent.ts` | The built-in agent: building the request, parsing SEARCH/REPLACE blocks, applying them all-or-nothing. |
| `guard.ts` | The path allowlist (`refusePath`) and the final-diff check (`checkDiff`, `guardWorktree`). |
| `gates.ts` (now `factory-runtime/gates.ts`) | The gate runner, the scrubbed environment, and the repository's own gates. `npm run verify` runs this file. |
| `events.ts` | Writes `events.jsonl` and adds the same events to the active tracing span. |
| `prompts/system.md` | The instructions given to the model. Plain text so students can read and change it. |

The factory reuses `src/telemetry.ts` for tracing, and tests live in `test/factory-*.test.ts` with two helpers: `test/helpers/fakeModel.ts` (a pretend model server) and `test/helpers/tempRepo.ts` (throwaway git repositories).

## 6. Decisions

### D1. The factory runs on each student's own computer

> **Superseded** by `open-factory.md` (OF3 and OF4): a run still happens on the owner's own computer, but is started by a self-hosted GitHub Actions runner (`.github/workflows/factory.yml`) in its own git worktree. `npm run factory` no longer exists.

- **Decision:** `npm run factory` runs locally. GitHub still hosts the repository, issues, pull requests and CI.
- **Why:** every student owns their own factory, with their own key and their own GitHub login; nothing needs to be set up in the cloud; it behaves the same on Windows, macOS and Linux.
- **What we gave up (tradeoff):** the tests the model's code runs on the student's computer. Mitigations: the agent can only propose text edits (it cannot run commands), protected paths cannot be edited, gates run with a scrubbed environment (D10), work happens in a separate worktree, and only trusted authors' tickets are accepted (D9). Running the gates inside Docker (a tool that runs programs in an isolated container) is a later hardening ticket **(planned)**.
- **Alternatives considered:** GitHub-hosted runners (cleaner isolation, but every student needs repository secrets and cloud setup, and pull requests made with the workflow's own token do not start CI; see D14); a shared server (shared secrets and one person's bill).

### D2. Two ways to start: one issue now, `--watch` later

- **Decision:** `npm run factory -- <issue#>` runs one issue. `npm run factory -- --watch` **(planned, milestone 4)** polls GitHub for issues labelled `factory`.
- **Why:** running one issue by hand is best for learning and debugging; watching is for hands-free use once the factory is trusted.
- **What we gave up (tradeoff):** the first version needs a person to type the command; there is no automatic start yet.
- **Alternatives considered:** only a GitHub label trigger (hard to debug, needs cloud runners); only manual (no automation).

### D3. Our own small coding agent

> **Superseded** by `open-factory.md` (OF5): in the rebuild each worker names a harness (agent program): `gemini` (default), `claude-code` or `codex`, and the runtime starts it. The built-in agent remains only in milestone 1.

- **Decision:** a small built-in agent (`factory/agent.ts`): one model call that returns edits. It cannot run commands, read arbitrary files or touch protected paths.
- **Why:** it is free, every prompt and reply can be saved and shown (good for teaching and for the course video), it fits free-tier request limits (one call, not dozens), and it is safe by construction.
- **What we gave up (tradeoff):** it is weaker on large changes across many files, because it cannot explore the repository itself. Claude Code and opencode are later upgrades behind one setting, `FACTORY_AGENT=builtin|opencode|claude` **(planned, milestone 7; not read by milestone 1)**.
- **Alternatives considered:** Claude Code (paid, a black box for teaching), opencode (extra tool to install), Aider (needs Python), OpenHands (needs Docker), the GitHub Copilot coding agent (paid).

### D4. Gemini powers the factory; the app also uses Gemini by default

> **Superseded** by `open-factory.md` (OF5): the factory now uses only local Ollama (`qwen2.5-coder:14b`) and needs no key. The app still uses Gemini by default.

> **Note:** the heading used to read "Ollama powers the app". That became false on 2026-12-14, when Gemini became the app's default provider (Ollama is optional). The decision text below is current; the "Why two models" and "Alternatives" lines are the original rationale and are kept as history. `open-factory.md` (OF5) sets `gemini-3.5-flash-lite` as the factory's model too, kept equal to `GEMINI_CHAT_MODEL` in `src/providers/gemini.ts`.

- **Decision (updated 2026-12-15):** the factory has no model settings of its own. It reads the app's `LLM_PROVIDER`, `LLM_MODEL` and the provider's standard key, and calls the same provider code in `src/providers/` (Gemini by default, with a free key; OpenAI and Claude need prepaid credits; Ollama is usually too weak for editing code). The system and user messages are joined into one prompt. The earlier decision was Gemini's OpenAI-compatible address with `FACTORY_MODEL_URL`, `FACTORY_MODEL` and `FACTORY_MODEL_KEY`; those names were removed so a student fills in one key once.
- **Why two models (original rationale, superseded):** writing correct code across several files needs a large model that a laptop cannot run. Answering a bakery question from three short passages works with a small local model, which is offline, private and needs no sign-up.
- **What we gave up (tradeoff):** the factory needs the internet and a key, and free-tier limits apply and change **(verify)**. On the free tier, Google may use prompts to improve its products, so never put private data in a ticket.
- **Alternatives considered:** Gemini for both (the app would need a key and internet, share the quota, and send customer questions to Google; **this was later chosen** for the app); Ollama for both (the factory would be unreliable); a paid model (cost and card sign-up for students).

### D5. Edits are SEARCH/REPLACE blocks checked with Zod

- **Decision:** the model answers with blocks of file name, exact old text and new text. We parse them and check their shape with Zod, up to 20 edits per answer.
- **Why:** replies stay short, and smaller models produce this format more reliably than whole files or diffs with line numbers.
- **What we gave up (tradeoff):** the old text must match the file exactly (once). A one-character slip means the edit is refused. Milestone 1 does not retry; milestone 2's self-repair will show the model the mismatch.
- **Alternatives considered:** whole-file replacement (long, wastes limited tokens, and risks dropping code); unified diffs (models often get line numbers wrong); a tool-calling agent (more capable but more moving parts).

### D6. All-or-nothing edits

- **Decision:** if any edit in an answer is refused or does not match, none are written.
- **Why:** half-applied changes are confusing and can look finished while being broken.
- **What we gave up (tradeoff):** one bad block wastes a whole attempt.
- **Alternatives considered:** applying the valid edits and reporting the rest.

### D7. The ticket form is the specification

- **Decision:** the form in `.github/ISSUE_TEMPLATE/factory-feature.yml` is the spec: summary, usage example, Given/When/Then criteria, the acceptance test, a files hint, out-of-scope notes and a dependencies checkbox. `factory/ticket.ts` rejects incomplete tickets.
- **Why:** it is deterministic and teaches that a specification is a contract. A fixed form means the same ticket always gets the same treatment.
- **What we gave up (tradeoff):** writing a good ticket takes effort. A later milestone may add an AI planner to help **(planned, milestone 7)**.
- **Alternatives considered:** a separate AI "spec agent" (more cost, less predictable); free-form issues (hard to validate).

### D8. The owner writes the locked acceptance test

> **Superseded** by `open-factory.md` (OF2 and OF6): tickets contain no code, and the factory writes the test. The locked-test commit and the guard stay; "a ticket without a test is rejected" no longer applies in the rebuild. Milestone 1 still behaves as described here.

- **Decision:** the acceptance test comes from the ticket, is saved as `test/acceptance/issue-N.test.ts` and committed before the agent runs. The agent may not change it, and the guard checks it again.
- **Why:** the strongest protection against cheating is that a human defines "done". The model cannot weaken a test it cannot touch.
- **What we gave up (tradeoff):** the owner must write a test for every ticket. A ticket without a test is rejected. The acceptance test must also already pass the project's lint rules, or the lint gate will fail on it (the fix step formats it first).
- **Alternatives considered:** letting the model write the tests (it can write tests that pass trivially); no acceptance test (no definition of done).

### D9. Only tickets from the owner, members and collaborators are accepted

- **Decision:** `authorAssociation` (GitHub's label for who wrote an issue) must be `OWNER`, `MEMBER` or `COLLABORATOR`.
- **Why:** the acceptance test is run as code on the student's computer, and the repository is public, so anyone could open an issue. A stranger's test must never run there. This rule was added after an automated review flagged exactly this risk.
- **What we gave up (tradeoff):** outside contributors cannot use the factory. It also does not stop a trusted person from pasting unsafe code; they are trusted.
- **Alternatives considered:** a `factory` label as the only gate (more people may be able to add it than should be trusted to run code); a manual read of every ticket (slow and easy to skip).

### D10. Gates run with a scrubbed environment

- **Decision:** every gate starts with only a short allowed list of variables (such as `PATH` and the temporary folder) plus `CI=true`. every API key (`GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`), `GITHUB_TOKEN` and everything else are removed.
- **Why:** the gates run code the model wrote. That code must not be able to read the model key from its environment. A test proves a secret-looking variable is invisible to a gate process, and includes a control run showing the same probe sees it without scrubbing. `CI=true` also stops snapshot tests from rewriting themselves.
- **What we gave up (tradeoff):** a gate that truly needs another variable fails until it is added to the allowlist. A scrubbed environment hides the key but is not a sandbox: code can still read files or use the network (see D1).
- **Alternatives considered:** passing the full environment (leaks the key); running in Docker (stronger, but heavy for students; planned).

### D11. Anti-cheating: allowlist, guard, regression suite

- **Decision:**
  1. The applier accepts edits only to files under `src/` and **new** files under `test/`. It refuses existing tests, `test/acceptance/`, snapshots, `factory/`, `.github/`, `package.json`, the lockfile, `tsconfig*.json`, `biome.json`, the Vitest config, `docs/`, `bakery-docs/` and `eval/`. Paths with `..`, absolute paths, and characters other than letters, digits and `. _ - /` are refused.
  2. The **guard** gate re-checks the final list of changed files against the locked commit after the formatter and everything else. Deleting or renaming files is a violation.
  3. The existing tests are the **regression suite**: the model cannot edit them, so they stay a fair judge of whether it broke something.
  4. Snapshots never update themselves (`CI=true`).
- **Why:** a model told to "make the tests pass" will sometimes edit the tests, loosen the settings or delete the failing check. Two independent layers (the applier, then the guard) mean one mistake does not let a cheat through.
- **What we gave up (tradeoff):** legitimate changes to protected files (a new dependency, a test fix) need a human. In milestone 1 the guard runs only inside the factory; running it in CI too is planned **(milestone 2)**. A **red-green check** (new tests must fail before the change) is also planned **(milestone 7)**.
- **Alternatives considered:** a blocklist of bad paths (easy to forget one); trusting the prompt ("do not edit tests"), which models sometimes ignore.

### D12. Gates, their order, and one shared definition of "passing"

> **Note:** the rebuild keeps these checks as `x-checks` (extension fields) in `factory-runtime/checks.ts`, reusing `factory/gates.ts` and `factory/guard.ts` (`open-factory.md`, section 7).

- **Decision:** the order, cheapest first: a **format fix** (not a gate), then **guard**, **typecheck** (`tsc --noEmit`, the TypeScript compiler checking types), **lint** (Biome), **test** (`npm run test:unit`: Vitest, offline, using pretend Gemini and Ollama servers), **build**. In CI there is also **gitleaks** (a secret scanner). `npm run verify` runs `factory/gates.ts`, the same list the factory uses (without the fix step and the guard, which only make sense for a factory change).
- **Why:** cheap checks first means a failure is found in seconds and the slow ones are skipped. One shared definition of "passing" means a human, the factory and CI can never disagree about it. Biome is used instead of ESLint (the other common linter) because it is one tool with almost no configuration.
- **What we gave up (tradeoff):** the first failure hides later ones, so a student may fix problems one at a time. CI still runs its steps separately (on Linux only since 2026-12-15, to speed up checks).
- **Alternatives considered:** running every gate and listing all failures (slower, noisier feedback for the model); ESLint plus Prettier (two tools, more configuration).

### D13. Answer quality is evaluated later, not in the gates

> **Scope:** the "fake server only" rule below is a milestone 1 test rule for the fast suite and the gates. Real Gemini is allowed in the browser test and smoke checks (decision 2026-12-14). `open-factory.md` plans scorers and benchmarks as phase 5.

- **Decision:** checking the quality of the app's answers (a golden question list, real-model retrieval checks, optionally Promptfoo, a tool that scores model answers) is deferred to milestone 6 **(planned)**.
- **Why:** tests against a fake server prove features deterministically. A model-based judge can disagree with itself from one run to the next, which would make the inner loop unstable and break self-repair.
- **What we gave up (tradeoff):** until then the factory cannot tell whether a change made answers worse in real use. Retrieval-related tickets need a human look.
- **Alternatives considered:** a real-model judge in every run (flaky, slow, and needs a real model, such as Gemini with a key or Ollama installed, everywhere).

### D14. Pull requests use the student's own `gh` login

- **Decision:** when milestone 3 opens pull requests, the local factory uses the student's own GitHub command-line login (`gh`). No personal access token secret and no GitHub App are needed.
- **Why:** GitHub deliberately does not start CI for pull requests opened with a workflow's built-in token, to prevent endless loops. A cloud factory would therefore need a personal token or a GitHub App just to get CI to run. A local factory acts as the student, whose pull requests do start CI.
- **What we gave up (tradeoff):** the student must be signed in with `gh`, and pull requests are attributed to that student.
- **Alternatives considered:** a fine-grained personal access token stored as a secret (a secret to leak and rotate); a GitHub App (more setup).

### D15. Merging: human approval first, auto-merge later

- **Decision:** the owner reviews and approves the first few factory pull requests. After that, **auto-merge** (GitHub merges by itself once required checks pass) may be switched on **(planned, milestone 5)**. A new dependency, a diff over about 300 lines, a hit budget or a missing locked test always means `needs-human`.
- **Why:** trust is earned. Early reviews show what kinds of mistakes the factory makes before it is allowed to merge alone.
- **What we gave up (tradeoff):** early on, the owner's time. Later, a bug that passes every check can be merged.
- **Alternatives considered:** auto-merge from day one (risky before trust exists); manual merging forever (does not scale).

### D16. The repository is public

- **Decision:** the repository is public.
- **Why:** public repositories get unlimited free CI minutes, branch rules (including auto-merge) and secret scanning, and others can copy it as a template.
- **What we gave up (tradeoff):** anyone can read the code and open issues, which is why D9 exists. Nothing secret may ever be committed.
- **Alternatives considered:** a private repository (limited minutes, and some features are paid).

### D17. Secrets stay in `.env`; the model and the gates never see them

- **Decision:** the key lives in the gitignored `.env` file and is read only by `factory/llm.ts`, which sends it in a request header. It is not passed to the gates (D10), not placed in prompts, and not written to `events.jsonl` or to spans. gitleaks scans every pull request. Never paste a key into a chat, an issue or a commit.
- **Why:** a leaked key can be used by others, and a public repository is scanned by bots within minutes.
- **What we gave up (tradeoff):** each student creates and manages their own key.
- **Alternatives considered:** one shared key (everyone shares one quota and one leak risk).

### D18. Logging: `events.jsonl` now, tracing and Langfuse later

- **Decision:** every run writes `.factory/runs/issue-<issue number>/events.jsonl` (one JSON record per line: run started, ticket accepted or rejected, worktree created, context picked, model called with token counts and delay, edits applied or refused, each gate passed or failed with its last lines of output, run finished). `factory/events.ts` also adds each event to the active **span** (one timed step in a trace) using the existing `src/telemetry.ts`. The span tree is `factory.run` (session `issue-N`) containing `factory.ticket.parse`, `factory.attempt` (a `chat` span for the model and `factory.edits.apply`) and one `factory.gate` per gate. Sending spans to **Langfuse** (a dashboard for AI applications), United States region, is a later ticket **(planned)**. Prompt and answer text is recorded on spans only when `TRACE_CONTENT=true`.
- **Why:** the owner wants maximum logging so every run can be understood afterwards and shown in teaching. A plain file needs no account.
- **What we gave up (tradeoff):** logs can hold ticket text and error output, so they stay in the gitignored `.factory/` folder. Spans never hold keys, headers or environment variables.
- **Alternatives considered:** console output only (lost when the window closes); a hosted dashboard first (needs sign-up before anything works).

### D19. One ticket at a time, one package

- **Decision:** the factory handles one issue per run, and the app and the factory share one `package.json`.
- **Why:** parallel tickets would conflict in the same files and burn the free request limits. One package keeps setup to a single `npm install`, and lets the factory reuse the app's tests and tracing code.
- **What we gave up (tradeoff):** throughput, and the factory's own dependency (`zod`, development only) lives next to the app's.
- **Alternatives considered:** separate packages in a workspace (more setup for little gain at this size).

### D20. Self-repair (planned, milestone 2)

- **Decision:** the inner loop will allow at most 3 attempts, with time and token limits and **no-progress detection** (stop if two attempts fail the same way). After giving up, the factory will open a draft pull request marked `needs-human` with the failure details.
- **Why:** models often fix their own mistakes when shown the error, but unlimited loops burn quota and time without converging.
- **What we gave up (tradeoff):** some fixable tickets will be handed back to a human.
- **Alternatives considered:** a single attempt forever (simple but fragile); unlimited retries (costly).

### D21. The pull request stays out of milestone 1

- **Decision:** milestone 1 stops at a reviewable worktree.
- **Why:** each milestone should be small enough to understand and test completely offline. Opening pull requests needs real GitHub access, which cannot be tested without side effects.
- **What we gave up (tradeoff):** a person commits and pushes by hand for now.
- **Alternatives considered:** building everything at once (a large, untestable first step).

### D22. Implementation choices in milestone 1

| Choice | Why | Cost |
| --- | --- | --- |
| Gate commands are fixed text run through a shell. Paths from the model are only passed on after they match a strict safe-character rule. | `npm` is a script on Windows and needs a shell to start; fixed text means no outside text can become a command. | One more rule to keep (the path rule in `guard.ts`). |
| The guard compares against the commit that locks the acceptance test. | Any later change to that file, even by a formatter, shows up as a change to a protected path. | The worktree must have that commit; the run creates it. |
| The model call times out after 3 minutes; each gate after 10 minutes. | A stuck request or test must not hang the student's computer. | A very slow gate is reported as failed. |
| The worktree and branch of an earlier run block a new run for the same issue, with the exact commands to remove them. | Never silently overwrite someone's work. | A manual cleanup step before retrying. |
| Tests use a fake model server, throwaway git repositories and a faked `gh`. | The factory is never run against the real app in tests, and no key is needed. | The real Gemini endpoint, real `gh` output and the real gates inside a worktree are only checked by a real run. |
| The context picker only considers files listed by `git ls-files` (see D23). | A file git does not track, such as a stray secrets file or local notes, can never be sent to the model. | A new file the student has not yet added to git cannot be used as a hint. |

### D23. Context comes only from files git tracks

- **Decision:** `factory/context.ts` builds its list of candidate files from `git ls-files` (run with an argument list, never a shell string) in the worktree. This applies to every source: `AGENTS.md`, the ticket's "Files hint" and the ranked source and test files. A candidate that git does not track is skipped, and when the file exists the skip is recorded as a `context.skipped` event with a `path` and a `reason`. The older refusals (names starting with `.env`, paths outside the repository) stay as a second layer.
- **Why:** reading the filesystem and refusing known bad names is a deny-list: anything not on the list (a secrets file with another name, local notes, `node_modules`, `.factory`) could be sent to Gemini. An allow-list of tracked files is safe by default, because the worktree is a checkout of committed files.
- **What we gave up (tradeoff):** a file must be tracked to be shown to the model, so a ticket cannot hint at a file that only exists on one computer. A tracked file that happens to hold a secret is still sent unless its name starts with `.env`; gitleaks and review remain the protection for that.
- **Alternatives considered:** a longer deny-list (always incomplete); reading `.gitignore` ourselves (git already knows the rules, and untracked files that are not ignored would still pass).

## 7. Milestone roadmap

> **Superseded in part.** This roadmap belongs to the milestone 1 factory. The rebuild's phases (1 and 2 built; 3 cloud, 4 plain-language issue form and removal of milestone 1 code, 5 scorers and benchmarks planned) are in `open-factory.md`, section 6, and replace M2 to M5 where they overlap. M6 and M7 ideas are partly covered by OF5 and phase 5.

| Milestone | What it adds | Status |
| --- | --- | --- |
| M0 | The app, CI, `AGENTS.md`, the ticket form | **Done** |
| M1 | One-shot local run: ticket check, worktree, locked test, one model call, edit applier, gates, events | **Done (this branch)** |
| M2 | Self-repair (up to 3 attempts), guard also run in CI | Planned |
| M3 | `--publish` opens a pull request with the student's `gh` login | Planned |
| M4 | `--watch`: poll GitHub for issues labelled `factory` | Planned |
| M5 | Auto-merge after the owner has approved the first few pull requests | Planned |
| M6 | Answer-quality evaluation (golden questions, recall at 3) | Planned |
| M7 | Agent adapters (Claude Code, opencode), an AI planner, the red-green check, CI-failure retry | Planned |

Also planned, without a milestone: Docker isolation for the gates (D1) and sending spans to Langfuse (D18).

## 8. What milestone 1 does not do

- No second attempt: a mismatch or failing gate ends the run.
- No commit, push or pull request.
- No `--watch`, no label trigger, no auto-merge.
- No Docker isolation; no check of the model's answer quality.
- No `FACTORY_AGENT` switch; only the built-in agent exists.
- The guard is not yet part of CI.
- The factory has never been run against the real app or the real Gemini service in this branch: it is verified only by offline tests. Treat the first real run as a trial.

## 9. Glossary

| Term | Meaning |
| --- | --- |
| **Acceptance test** | Test code in the ticket that fails today and must pass when the feature is done |
| **Auto-merge** | GitHub merges a pull request by itself once the required checks pass |
| **Biome** | The project's formatter and linter, one tool |
| **CI** (continuous integration) | Checks GitHub runs automatically on every proposed change |
| **Context** | The repository files shown to the model with the ticket |
| **Events file** (`events.jsonl`) | A log with one JSON (JavaScript Object Notation) record per line |
| **Gate** | An automatic check that must pass: guard, typecheck, lint, test, build |
| **gh** | GitHub's command-line program |
| **Gemini** | Google's hosted language model, used by the factory and, by default, by the bakery app |
| **gitleaks** | A scanner that finds accidentally committed secrets |
| **Guard** | The gate that re-checks the final list of changed files against the rules |
| **Inner loop / outer loop** | Edit-check-repair on the computer / ticket-pull-request-CI-merge on GitHub |
| **Issue** | A request on a repository's GitHub page; here, the ticket |
| **Langfuse** | A dashboard for AI application traces (planned) |
| **Lint** | Automatic style and likely-mistake checks |
| **Ollama** | A program that runs language models on your own computer; the optional offline choice for the bakery app (Gemini is the default) |
| **Open Factory Spec** | A published file-based format for describing a software factory; our rebuild follows it (`open-factory.md`) |
| **Pull request** | A proposed change that people review before it joins the main code |
| **Red-green check** | Proof that a new test fails before the change and passes after (planned) |
| **Scrubbed environment** | A reduced set of environment variables given to the gates, with secrets removed |
| **SEARCH/REPLACE block** | An edit written as file name, exact old text and new text |
| **Span** | One timed step in a trace |
| **Token** | A piece of text a model reads or writes, roughly four characters |
| **Vitest** | The test runner |
| **Worktree** | A second working folder of one git repository, on its own branch |
| **Zod** | A library that checks data has the expected shape |
