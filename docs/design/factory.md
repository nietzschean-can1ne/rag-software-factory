# Design: the software factory

Status: approved; milestones 0 and 1 are built (`factory/`: one-shot local run, no retries, no pull requests). Decisions dated 2026-12-12.

## One paragraph

A student writes a GitHub issue with a fixed form (the form is the spec, including a locked acceptance test) and labels it `factory`. The factory, running on the student's own computer, reads the issue, asks a strong cloud model (Gemini, free API key) for edits, runs the quality gates, feeds failures back for up to three attempts, and then opens a pull request using the student's own `gh` login. Normal CI on three operating systems checks it independently. The app's tests use a fake Ollama, so no real model is needed by any gate.

## Why two different models

The bakery app uses Ollama so it stays offline and needs no sign-up. The factory's coding agent needs a far stronger model than a laptop can run, so it calls Gemini. The Gemini key lives in `.env` and is never passed to the gates.

## Loops

- **Inner loop** (`factory/run.ts`): edit -> gates -> feedback, at most 3 attempts.
- **Outer loop** (GitHub): issue -> pull request -> independent CI -> merge.
- One shared gate script, `factory/gates.ts`, is the same thing as `npm run verify`.

## Where it runs

On each student's own machine; every student owns their own factory. Because pull requests are opened with the student's own `gh` login, no personal access token secret and no GitHub App are needed. Work happens in a git worktree (`.factory/worktrees/issue-12`). The repository is public.

Ticket intake supports both `npm run factory -- <issue#>` (one issue) and `npm run factory -- --watch` (polls GitHub for issues labelled `factory`).

## Coding agent

We build our own small agent (about 150 lines, `factory/agent.ts`) that calls Gemini and returns SEARCH/REPLACE edit blocks plus new files, validated with Zod. Claude Code and opencode are later upgrades behind `FACTORY_AGENT=builtin|opencode|claude`; the model endpoint is configurable (`FACTORY_MODEL_URL`, `FACTORY_MODEL`, `FACTORY_MODEL_KEY`). Not chosen: Aider (Python), OpenHands (Docker), Copilot coding agent (paid).

## Spec: the ticket form

`.github/ISSUE_TEMPLATE/factory-feature.yml` (already in the repository) has these fields: summary, usage example, Given/When/Then acceptance criteria, acceptance test (Vitest code, locked to `test/acceptance/issue-N.test.ts`), files hint, out of scope, and a checkbox allowing new dependencies. `factory/ticket.ts` parses and validates the issue and rejects incomplete tickets. The owner writes the locked acceptance test for each ticket.

## Gates (cheapest first)

0. `biome check --write` (a fix step, not a gate)
1. guard: protected paths and diff check
2. `tsc --noEmit`
3. `biome ci`
4. `vitest run` (unit, end to end, locked acceptance test; three operating systems in CI)
5. `npm run build`
6. gitleaks (CI only)
7. retrieval evaluation (later)

## Anti-cheating

The applier accepts edits to `src/**` and new files under `test/` only. It refuses existing test files, `test/acceptance/`, snapshots, `factory/`, `.github/`, `package.json`, the lockfile, `tsconfig*.json`, `biome.json`, the Vitest config, `docs/`, `bakery-docs/` and `eval/`. The guard re-checks the final diff in the inner loop and again in CI. The locked acceptance test comes from the ticket; the existing suite acts as the regression check. `CI=true` stops snapshots from updating themselves. Later: a red-green check (new tests must fail on `main`).

## Self-repair

Up to 3 attempts. Feedback to the model: the failing gate and command, the first ~40 lines of the error, the current contents of touched files, and a summary of earlier attempts. Circuit breakers: 3 attempts; 30-minute job and 5-minute gate limits; 60,000 tokens per run; stop when the same error repeats or nothing changed; one wait on a rate limit; one ticket at a time. On giving up: a draft pull request labelled `factory:needs-human`, a report, and a mention of the owner. A CI failure after a green inner loop also becomes `needs-human`.

## Human touchpoints

Write the issue and add the label. The owner approves the first few factory pull requests, then auto-merge may be switched on. Always `needs-human`: a new dependency, a diff over about 300 lines, a hit budget, or a missing locked test.

## Evaluation (later)

Milestone 6: `eval/golden.json` with about 20 bakery questions and expected chunk ids, real `nomic-embed-text` in CI, recall at 3, blocking only for retrieval tickets. Optionally Promptfoo with an Ollama judge as a non-blocking report.

## Layout when built

`factory/{run,ticket,context,llm,agent,gates,guard,publish,events}.ts`, `factory/prompts/system.md`, `test/acceptance/`, `eval/golden.json`, `.github/workflows/factory.yml` (optional), and `.factory/` (gitignored run logs). The context builder reads only `git ls-files`, never `.env`. `factory/events.ts` writes `.factory/runs/<issue>/events.jsonl` (ticket accepted or rejected, attempt, model call tokens and latency, edits applied or refused, gate pass or fail, run result, pull request opened or merged).

## Milestones

| | |
| --- | --- |
| M0 | The app, `ci.yml`, `AGENTS.md`, the issue template. **Done in version zero.** |
| M1 | One-shot local run |
| M2 | Self-repair, locked test, guard |
| M3 | `--publish` opens a pull request |
| M4 | `--watch` intake |
| M5 | Auto-merge |
| M6 | Evaluation |
| M7 | Agent adapters, planner, red-green check, CI-failure retry |
