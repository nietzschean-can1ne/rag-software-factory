# Design: the software factory

This is how the factory works today, stage by stage, and what it can and cannot do. Why it follows the Open Factory Spec (the open file format by Warp that describes a software factory), what we support of that spec and the decisions behind it are in [`open-factory.md`](open-factory.md). A student's step-by-step guide to using it is [`../factory-guide.md`](../factory-guide.md).

(The first factory, "milestone 1", ran on each student's computer with Gemini and a ticket form. It was replaced by this one; its decisions D1 to D23 were deleted from this file because the code they describe no longer exists. Git history has them.)

## 1. What the factory is

A program that turns one plain-language GitHub issue into a tested change and a draft pull request (a proposed change that is not ready to merge until a person says so), using an AI (artificial intelligence) model configured by `FACTORY_AGENT` (Claude Code on your Claude subscription by default, or local Ollama, Gemini, OpenAI or Grok).

- **The blueprint** is `factory/factory.yaml` plus one prompt per stage (`factory/stages/`) and one rules file per worker (`factory/workers/`). Nothing in `factory/` is TypeScript.
- **The runtime** is `factory-runtime/`. It reads the blueprint, checks it against the spec's schemas, then runs it for one issue.
- **The model** is chosen by `FACTORY_AGENT`: `claude` by default (Claude Code on your Claude subscription, `claude-opus-5-5` at medium effort), `ollama` (`qwen2.5-coder:14b`, 14 billion parameters, about 12 GB (gigabytes) of memory while running, at temperature 0 and a 16,384-token context window, `NUM_CTX` in `factory-runtime/agent.ts`), or `gemini`, `openai` or `grok` via `factory-runtime/providers.ts`.
- **The place it runs** is a self-hosted runner (a GitHub Actions program on the owner's own personal computer, next to Claude Code or Ollama), started by `.github/workflows/factory.yml`.

## 2. One run

```text
GitHub event (new issue, label, comment, button, automatic retry)
  gate job (ubuntu-latest)   factory-runtime/trigger.ts decides: start or not
  build job (self-hosted)    one run per issue at a time
    check Claude Code (default) or Ollama (when FACTORY_AGENT=ollama)
    npm ci
    node factory-runtime/run.ts N
        check the factory/ tree and refuse what we cannot honour       spec.ts, support.ts
        read the ticket, trusted author only                           ticket.ts
        worktree .factory/worktrees/issue-N on branch factory/issue-N  worktree.ts
        triage        ready?  -- no --> end ("needs info")
        write-tests   test/acceptance/issue-N.test.ts, committed and locked
        implement     src/** and public/**, until npm run verify passes
        handoff       a short summary (read only)
        branch check  every file the whole run changed stays inside the rules
        write the comment, pull-request.md and result.json             report.ts
    upload the run folder (artifact factory-issue-N)
    push the branch, open a draft pull request "Closes #N" (only when finished)
    start ci.yml on the branch (pull requests opened with the built-in token start no workflows)
    comment on the issue, set exactly one status label
```

Routing is in `run.ts` (`nextStage`): a stage with one `to` goes there; triage goes to `write-tests` when its answer starts with `ready` and to `end` otherwise. `handoff` runs only if every earlier stage passed.

A stage (`stage.ts`) builds its prompt (worker rules, stage task, the ticket marked as data, earlier results, one line naming the installed npm packages), calls the agent loop, runs its `x-checks`, and commits its edits when every check passed. If a check fails the stage gets **one more attempt** with the failed check's output as feedback; if the second attempt fails too, its edits are thrown away (`worktree.ts`) and the report lists them. A blown token budget ends the stage at once, with no second attempt.

The run folder `.factory/runs/issue-N/` (ignored by git) holds `events.jsonl`, `comment.md`, `pull-request.md` (only when finished), `result.json` (the status label) and one agent log per stage call.

## 3. Stages and workers

| Stage | Worker | Writes files? | What it does | Limits (`x-max-turns`, `x-token-budget` / `x-claude-token-budget` input tokens, `x-timeout-minutes`) |
| --- | --- | --- | --- | --- |
| `triage` | `foreman` | no (`x-read-only`) | Says `ready`, or lists in plain words what the ticket is missing. Never asks the author for code or tests. | 8, 60,000 / 600,000, 10 |
| | | | **Spec stage (pull request 61).** Triage is also the spec stage. Before it answers, code (`extensions/code-facts.ts`, switched on by `x-code-facts: true`) reads the source files, lists their exported functions, copies in full the files the ticket's words point at and finds which existing tests pin exact output. Triage then answers `ready` followed by a plain spec (for each behaviour: input, expected result, file and function to change), or lists plain questions. The spec goes to write-tests and implement; the issue comment shows the facts, then the spec marked as written by the model. |
| `write-tests` | `test-writer` | one file | Writes `test/acceptance/issue-N.test.ts` (Vitest, fake Gemini and fake Ollama servers only). It must fail today because the feature is missing. | 20, 160,000 / 1,500,000, 30 |
| `implement` | `implementer` | `src/**`, `public/**`, new tests | Changes the app until the locked test and `npm run verify` pass. | 30, 240,000 / 3,000,000, 60 |
| `handoff` | `foreman` | no (`x-read-only`) | A short summary for the issue. The comment labels it "written by the model (not checked)". | 3, none, 10 |

The numbers are the ones in `factory/factory.yaml`, which is the truth. The three workers (`factory/workers/*/worker.md`) hold the standing rules of each role: the foreman's (everything is reported on the issue), the test writer's (never write a test that passes just to dodge a good one; every behaviour in the ticket becomes a real `expect`; one file only) and the implementer's (edit with `edit_file`, not `write_file`, for an existing file; follow `AGENTS.md`; change only allowed files).

### The agent loop (`factory-runtime/agent.ts`)

Plain `fetch` to Ollama `POST /api/chat` (in Ollama mode, at temperature 0) or to a hosted provider's OpenAI-compatible `/chat/completions` endpoint (`hostedChat` with `factory-runtime/providers.ts` for `gemini`, `openai` and `grok`, supporting `FACTORY_MODEL` overrides and up to 2 retries on HTTP (HyperText Transfer Protocol) 429 or 503), with no external agent program. Five tools: `list_files`, `read_file`, `edit_file` (replace one exact piece of an existing file, with an indentation-tolerant match and an empty `old_text` meaning "append"), `write_file` (new files) and `run_tests` (the stage's test command; read-only stages get only the first two). Every path is checked: nothing outside the worktree, nothing in `.git`, nothing the guard refuses. A model that writes its tool call as JSON (JavaScript Object Notation) text, even after a sentence of prose or inside a code fence, is understood. A turn is one model reply plus its tool calls; the loop ends when the model answers with no tool call, at `x-max-turns`, or at `x-timeout-minutes`. Token counts (`prompt_eval_count` / `eval_count` from Ollama, or `usage` from hosted providers) are summed per stage for the token table and the budget.

## 4. Checks

A stage lists its checks in `x-checks`; the runtime runs them in order and stops at the first failure. They are code, so the model cannot skip them (`checks.ts`).

| Check | After | Passes when | Code |
| --- | --- | --- | --- |
| `token-budget` | every stage with a budget | input tokens used are within `x-token-budget` (or `x-claude-token-budget` in Claude mode; unknown usage passes and says so) | `extensions/token-budget.ts` |
| `spec-aim` | triage | each "Where to change it" line names a file and function, avoids test-pinned functions and covers every place the ticket names (soft check: gives triage one repair turn; if still wrong, the run continues and `report.ts` adds a note) | `extensions/spec-aim.ts` |
| `files-changed` | write-tests, implement | at least one file is new, changed or deleted | `extensions/files-changed.ts` |
| `acceptance-test-only` | write-tests | the stage created that one file and nothing else | `extensions/acceptance-test.ts` |
| `acceptance-test-is-real` | write-tests | it has `expect` checks and none is skipped, focused or unfinished | `extensions/acceptance-test.ts` |
| `acceptance-test-fails` | write-tests | it fails today, and for the right reason (a failed `expect` or a missing export, not a broken import or app start) | `extensions/acceptance-test.ts` |
| `acceptance-test-matches-spec` | write-tests | the test asserts no exact string or status code that appears in neither the issue nor the spec | `extensions/acceptance-matches-spec.ts` |
| `protected-paths` | implement | only `src/**`, `public/**` and new files under `test/` changed (rules in `guard.ts`) | `extensions/protected-paths.ts` |
| `locked-test-unchanged` | implement | the acceptance test is exactly as committed | `extensions/acceptance-test.ts` |
| `verify` | implement | `npm run verify` passes: typecheck, lint, test, build (`gates.ts`) | `checks.ts` |

After the last stage, `branchProblems` (`checks.ts`) looks at every file the whole run committed, from the starting commit to HEAD. Stages without checks (triage, handoff) could otherwise have committed something, such as a workflow file, that the pushed branch would carry into CI (continuous integration).

### Claude Code mode (`factory-runtime/claude-code-agent.ts`)

`FACTORY_AGENT` (`claude` by default; `ollama`, `gemini`, `openai`, `grok`) picks the harness for every worker (`extensions/factory-agent.ts`). `claude` is the spec's own harness value `claude-code`; the others stay `ollama`-type harnesses that run our loop (`factory-runtime/agent.ts` with `factory-runtime/providers.ts`). The model and effort come from `x-claude-code` in `workerDefaults` (`claude-opus-5-5`, `medium`); effort is passed as `claude --effort`.

For each stage the runner starts `claude -p --output-format json --model … --effort … --max-turns <x-max-turns> --tools … --allowedTools …` in the worktree and sends the same prompt the Ollama loop gets on standard input. Decisions:

- **Subscription only.** `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` are removed from the child's environment (tested), `--bare` is never used, and `factory.yml` refuses a runner that has either set. There is never per-token billing. The `total_cost_usd` the JSON reports is shown only as "what this would cost on the API (application programming interface); not billed on a subscription".
- **Allowed tools instead of skipping permissions.** Triage and handoff get Read, Glob, Grep. Write-tests and implement add Edit, Write and Bash limited to the stage's test command, `npm run verify` and `npm run format`. No web tools, no git: the factory commits, pushes and opens the pull request.
- **Same checks, repair by resuming.** After the stage the usual checks run (`stage.ts`). A failed final check (compile, verify) or failed stage check goes back through `claude -p --resume <session id>`, never a new session. `x-claude-token-budget` replaces `x-token-budget` because Claude Code counts cached input tokens and resends its own large instructions every turn.
- **Ollama only.** `read-before-edit`, `edit-cycle-guard`, `repeated-call-nudge` and the syntax gate on each edit run inside `agent.ts` and do not apply here (Claude Code has its own read-before-edit rule).
- **First launch.** `extensions/first-launch.ts` asks the one question when `FACTORY_AGENT` is unset and standard input is a terminal, saves the answer to `.env`, and never asks without a terminal.

## 5. Extensions beyond the spec

The spec ignores keys that start with `x-` and `factory-runtime/support.ts` lists the ones this runtime knows. Everything we added is one file in `factory-runtime/extensions/` that says at its top why it exists. Most answer something seen in a real run of a small model; `factory-agent` and `first-launch` pick the harness and model.

| Extension | What it does | Why it exists |
| --- | --- | --- |
| `token-budget` | The `token-budget` check and the `x-token-budget` / `x-claude-token-budget` keys | A looping model must not run for hours. Local tokens cost nothing, so this is a guard, not a bill. |
| `files-changed` | The `files-changed` check, plus one repair turn that tells the model to save its work | Issue 22: the model pasted its new code into its chat answer and never called `write_file`; the later failure did not say so. |
| `acceptance-test` | `acceptance-test-only`, `-is-real`, `-fails` and `locked-test-unchanged` | No person approves the test (decision OF6), so strict code rules keep the test honest: real, failing for the right reason, then locked. |
| `protected-paths` | The `protected-paths` check | The model must never weaken a test or touch workflows, configs, docs, `bakery-docs/` or `factory/`. |
| `compile-gate` | When write-tests ends, compile the project and send errors back to the model (at most 2 repairs) | A test that does not compile fails for a reason that says nothing about the feature. |
| `verify-gate` | When implement ends, run `npm run verify` and send problems back in the same conversation (at most 2 repairs) | The model often stops while `verify` still fails, which would throw away work that one line would fix. |
| `auto-format` | Runs `npm run format` before `run_tests` and before checks in a stage that writes files | The lint step fails on layout, and a small model never lays code out exactly as Biome does. |
| `syntax-gate` | After each edit to a `.ts` file, check it still parses; if not, undo the edit and return the error with numbered lines. Also tries the "restated block" reading of an edit | The model leaves files that do not parse (a missing comma, a second copy of a function) and learns it only at the end. Uses Node's own TypeScript stripper and `node --check`; no dependency. |
| `edit-cycle-guard` | Remembers a hash of every content a file had during the stage; a write that restores an old content is undone | The model makes edit A, then B that undoes A, then A again until the turns run out. |
| `code-facts` | Code (no model) gathers the facts for triage: source files with exported signatures, the files the ticket points at, and the tests that pin exact output | Given a plain issue the model never opened `src/server.ts`, assumed Express and invented functions (issue 22, run 14). Tickets stay plain, so the factory finds the places itself. |
| `spec-aim` | The soft `spec-aim` check after triage (one repair turn; adds a note if still wrong) | Plain tickets sometimes produced vague specs or aimed at functions pinned by existing tests. |
| `acceptance-matches-spec` | The check `acceptance-test-matches-spec` | The test writer invented exact messages ("Missing source id", a 405 case) that nobody asked for. |
| `read-before-edit` | The loop remembers which files the model read or wrote in the stage; an `edit_file` on any other file is not applied, and the answer hands the model the file's content, which then counts as read | The model edits a file it never looked at, guessing its content (for example that a server uses Express), so every edit misses. |
| `repeated-call-nudge` | An exact repeat of a tool call is not run again and the model is told to finish; a call that failed twice the same way gets an extra sentence | A small model can repeat one call forever. A failed `run_tests` is never answered with "finish now". |
| `installed-packages` | One prompt line naming the packages in `package.json` | The model invents packages (an Express-style `app.post` in a project that uses `node:http`). |
| `auto-retry` | When main changes, retry open issues labelled `factory` and `factory: failed` | The fix for a failure may be the change that just landed. See section 7. |
| `factory-agent` | Reads `FACTORY_AGENT` and `x-claude-code` (model, effort) to choose the harness | Run each stage with Claude Code on a subscription (default) or with our own loop (`ollama`, `gemini`, `openai`, `grok`). |
| `first-launch` | The one-time model question, saved to `.env` | The owner and students pick a factory model once at a terminal, never again. |


## 6. Safety

- **Who can start a run.** Only the repository owner, members and collaborators. The `gate` job checks `author_association` for a new issue, and write access is needed to label, comment `/factory` in a labelled issue, or press the button. Issue text is only ever compared in `trigger.ts`, never run, and `trigger.ts` imports only Node built-ins (the gate runs before `npm ci`; a test enforces it).
- **The ticket is data.** It goes into prompts inside a tag whose closing text is defused, and never into a shell command.
- **No secrets for the model.** Gates and checks run with a scrubbed environment: `GEMINI_API_KEY`, `OPENAI_API_KEY`, `XAI_API_KEY`, `ANTHROPIC_API_KEY` and `LANGFUSE_SECRET_KEY` are deliberately not on the list (`ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` are also stripped from Claude Code). The agent logs redact anything key-shaped.
- **Protected files.** `guard.ts` refuses a path outside `src/`, `public/` and new files under `test/`, and any path with characters other than letters, digits and `. _ - /`.
- **The self-hosted runner** runs workflow files as the owner, so use a private repository and add runners only to repositories you own. `ci.yml` never uses it.
- **Never run `npm run open-factory` in tests or CI.** Tests use a fake Ollama and throwaway git repositories.

## 7. Workflows

| Workflow | Runs on | Starts when | Does |
| --- | --- | --- | --- |
| `ci.yml` (CI) | Ubuntu, Windows, macOS | a pull request, a push to `main`, or by hand (`factory.yml` starts it on each factory branch) | `npm ci`, then typecheck, lint, `test:unit`, build (the four steps of `npm run verify`) on all three systems, Playwright browser screenshots on all three systems (posted in one comment on same-repository pull requests; uses `GEMINI_API_KEY` when set except on `workflow_dispatch`, otherwise fake Gemini), and `gitleaks` (secret scan). |
| `ci-full.yml` (CI full) | Ubuntu, Windows, macOS | by hand only (`gh workflow run ci-full.yml --ref <branch>`) | `verify` on three systems plus the browser test and screenshots as artifacts; passes `GEMINI_API_KEY` when a person runs it on a trusted branch (otherwise fake Gemini). |
| `factory.yml` (Factory) | `gate` on Ubuntu, `build` on the self-hosted runner | a trusted person opens an issue; the `factory` label is added; an issue labelled `factory` and `factory: needs info` is edited; a trusted person comments exactly `/factory` on an issue labelled `factory`; the "Run workflow" button; `factory-retry.yml` | The run of section 2. One run per issue at a time (`concurrency` group `factory-issue-N`, the newest waiting run kept). |
| `factory-retry.yml` | Ubuntu | a push to `main` | Lists open issues labelled `factory` and `factory: failed`, asks `extensions/auto-retry.ts` which to retry, comments "**Factory:** automatic retry k of 2" and starts `factory.yml` for each. |

**Status labels.** After a run the issue has exactly one of `factory: done` (a draft pull request was opened), `factory: needs info` (only when triage says the ticket is not ready) or `factory: failed` (a check failed, a crash, a refusal, or a branch that could not be pushed). The runtime writes the label into `result.json`; the workflow creates missing labels and removes the other two.

**Automatic retry.** Only issues labelled `factory` and `factory: failed` (never `needs info`: those wait for a person), at most `MAX_AUTO_RETRIES = 2` per issue, ever, counted from the workflow's own comments so the count is visible on the issue, and never the issue whose own `factory/issue-N` pull request was just merged. A person can still comment `/factory` as often as they like. In Ollama mode, because temperature is 0, a rerun on unchanged code and an unchanged ticket gives the same result, so retries pay off only after `main` changed.

## 8. Monitoring a run

`factory.run` is the root span, with `factory.stage`, `invoke_agent <harness.type>` (`invoke_agent claude-code` or `invoke_agent ollama`), `factory.check` and `factory.gate` spans below it, using the same OpenTelemetry setup as the app ([`monitoring.md`](monitoring.md)). Spans are off unless `OTEL_TRACES_EXPORTER=console`. `events.jsonl` has one JSON line per event (`run.started`, `agent.chosen`, `ticket.accepted` or `ticket.rejected`, `worktree.created`, `worktree.branch-reset`, `stage.started`, `harness.finished`, `check.passed`, `check.failed`, `gate.passed`, `gate.failed`, `test.locked`, `stage.failed`, `stage.finished`, `definition.refused`, `run.finished`) and never keys or prompts. The issue comment is built by code from measured facts (result, path, Claude mode's `Mode`, `Turns` and `API price` alongside time and tokens, checks, changed files, thrown-away files, `Facts the factory found in the code`, `Spec written by the model (not checked)`, and on stage errors a collapsed `Last lines of the agent output` block) with the model's summary last, under its own heading.

## 9. What the factory can do today

The measurements below were made in Ollama mode. Claude mode's first real runs are in the pull request that added it.

Honest status, measured on real runs with `qwen2.5-coder:14b`:

- **A simple, single-place, plain-language issue passes.** Issue 50 (a health check route) went through triage, write-tests and implement and produced pull request 53 with no help.
- **A change that spans several files passed only with a code-like section.** Issue 22 (clickable sources: a new route, a prompt change and the chat page) passed (pull request 59) only after its ticket gained a "Where to change it" section naming the files and functions to touch. With plain words alone the model did not find the right places. The decision that tickets contain no code (OF2) stands; pull request 61 added the spec stage (code gathers facts and triage writes the spec, section 3), and pull request 64 (spec stage round 2) added the `spec-aim` check, deduplicated facts, and copyable fixes for `acceptance-test-matches-spec`. Measured in local Ollama runs on `qwen2.5-coder:14b`: plain issue 50 passes end to end, and plain issue 22 now passes `write-tests` before failing at `implement` (a small local model still struggles to turn the multi-file spec into passing code).
- **Known weaknesses of `qwen2.5-coder:14b`**, each one the reason for an extension in section 5:
  - it breaks syntax when it retypes more than a few lines, and restates a block so the old lines stay below the new ones;
  - it can answer with code instead of calling a tool, or write a tool call as text;
  - it repeats the same call, or undoes its own edit and redoes it;
  - it invents packages and APIs that the project does not have;
  - it writes acceptance tests that do not compile, assert strings the ticket never mentions, or fail for a broken import instead of the missing feature;
  - it stops while `npm run verify` still fails, and its layout never matches Biome;
  - with a 16,384-token context it cannot hold a large file and the conversation together, so tickets must be small. On a laptop without a graphics card it writes 5 to 15 tokens per second, so a stage takes minutes.
- **What follows.** Ask for one small thing in one or two files, give a real example of the expected result, and say what must not change. Re-running an unchanged ticket on unchanged code gives the same failure.
