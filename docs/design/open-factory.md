# Design: the Open Factory Spec and our decisions

The factory's definition is written in the **Open Factory Spec** (OFS), an open, declarative file format for software factories published by Warp under the MIT License. This file says why we use it, what we support, and the decisions (numbered OF1 and later) that shape our runtime. How a run works, the stages, the checks and the extensions are in [`factory.md`](factory.md); how to use the factory is in [`../factory-guide.md`](../factory-guide.md).

- Spec repository: <https://github.com/warpdotdev/open-factory-spec>
- Version used: `0.2.0` (`schemaVersion` in `factory/factory.yaml`). The spec's JSON (JavaScript Object Notation) Schema files are copied unchanged into `factory-runtime/spec-schemas/0.2.0/` (see the README there) and never edited.

## 1. Why the spec

1. **One portable description.** The factory is `factory/factory.yaml`, one prompt per stage and one rules file per worker: YAML (YAML Ain't Markup Language) and Markdown, readable by people and by any runtime that follows the spec.
2. **Any model, one place to name it.** `workerDefaults.harness` names the Ollama loop model (`qwen2.5-coder:14b`) and `workerDefaults["x-claude-code"]` names the Claude Code default (`claude-opus-5-5`, effort `medium`), while `FACTORY_AGENT` picks Claude Code (default), Ollama, or a hosted provider in `factory-runtime/providers.ts` (OF5).
3. **Roles, not one big prompt.** Each stage names a worker; each worker has its own standing rules.
4. **Checks the model cannot skip** (OF7), added with `x-` keys that the spec allows and other runtimes ignore.

## 2. Decisions

### OF1. Follow the spec, and refuse what we cannot honour

The tree in `factory/` is validated against the spec's own schemas (`factory-runtime/spec.ts`, with Ajv, a development-only dependency) plus the rules that span several files (SPEC.md section 5). `factory-runtime/support.ts` then refuses, by name and before any work starts, the spec features that would change what the factory does if they were quietly ignored. The spec says a runtime must reject a configuration it cannot enforce. *Gave up:* some valid spec files are refused.

### OF2. Tickets are plain language: no code in a GitHub issue

A ticket is any title and any body, with no form and no required headings. Whether it has enough detail is the triage stage's decision, not a parser's. The only thing `ticket.ts` rejects is an author who is not trusted. *Why:* people who file issues do not write code, and a task in the spec is a prompt plus success criteria in prose. *Gave up:* the test is not written by an independent person (OF6 keeps it honest). *Cost seen:* a multi-file change needed code-like pointers to succeed; see `factory.md` section 9.

### OF3. Runs happen on the owner's own computer (a self-hosted runner)

`.github/workflows/factory.yml` runs the build job on a self-hosted runner on the owner's computer, next to Claude Code (signed in with a Claude subscription, the default), local Ollama (`FACTORY_AGENT=ollama`), or the loop calling a hosted provider. We first planned GitHub Codespaces and GitHub-hosted runners; neither was built, because Claude Code's subscription sign-in and local Ollama both live on the owner's own machine. *Gave up:* the computer must be on with the runner running, and the runner executes workflow files as the owner, so the repository should be private and only trusted people can start a run (OF9). `ci.yml` (continuous integration, CI) stays on GitHub's own hosted machines (Ubuntu, Windows and macOS).

### OF4. No automations, runners, devcontainer or image

The spec's `automations/` and `runners/` folders are not used. What starts a run is the workflow plus `factory-runtime/trigger.ts`. *Gave up:* the factory is less portable than a full spec tree; another runtime would need its own trigger.

### OF5. Two harnesses: Claude Code (default) and our own agent loop

Two harness types are supported (`factory-runtime/support.ts`): `claude-code` (default, `FACTORY_AGENT=claude`, running `claude -p` via `factory-runtime/claude-code-agent.ts` on a Claude subscription) and `ollama` (our own loop in `factory-runtime/agent.ts`, talking to local Ollama at temperature 0 or to Gemini, OpenAI or Grok via `factory-runtime/providers.ts`). Any other harness type is refused. *Why:* Claude Code is much stronger on multi-file tickets while keeping our prompts, tool limits and checks; Ollama remains free, offline and private with no key; hosted models share one OpenAI-compatible loop. *Gave up:* Claude mode requires a subscription with usage windows, while the 14-billion-parameter local Ollama model is slower and weaker, so checks still do the judging.

### OF6. No approval step for the test; strict rules keep it honest instead

The generated test is not sent to a person. A separate worker writes it from the ticket alone, before any feature code exists, under rules stated in `factory/workers/test-writer/worker.md`: never write a test that passes in order to avoid writing a good one, every behaviour in the ticket becomes a real check, nothing skipped, and it must fail first (OF8). The implementer cannot change it (OF7). *Gave up:* nobody reads the test before the feature is built; the pull request shows the test first, so the reviewer sees it.

### OF7. Our automatic checks stay, and are called "checks"

After a stage the runtime itself runs its `x-checks`: token budget, files changed, `spec-aim`, acceptance test rules (including `acceptance-test-matches-spec`), protected paths, locked test unchanged, `npm run verify`. They are code, not instructions. Each is one file in `factory-runtime/extensions/` (table in `factory.md`). "Gate" is kept only for the loop's own final repairs (`compile-gate`, `verify-gate`, `syntax-gate`) and for the CI gates in `gates.ts`. *Gave up:* another runtime would ignore `x-checks`, so there the checks would have to live in the agent's instructions.

### OF8. The test must fail before the feature exists

After the test is written the runtime runs it and requires it to fail, for the right reason (`acceptance-test-fails`). A test that already passes proves nothing. *Cost:* one extra test run per ticket.

### OF9. Security rules

Trusted authors only (owner, members, collaborators). Default `claude` mode (Claude subscription; `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` are stripped and refused) and `ollama` mode need no API (application programming interface) key; optional hosted modes (`gemini`, `openai`, `grok`) read their key from the environment and never pass it to checks, logs or issue comments. Checks always run with a scrubbed environment. Job tokens in `factory.yml` ask only for the permissions each job needs. The `networkPolicy` in `factory.yaml` (GitHub and the npm registry) is documentation, not enforced. No MCP (Model Context Protocol) servers.

### OF10. Folder layout

`factory/` holds only spec files; all TypeScript is in `factory-runtime/`. The bakery app and factory support multiple providers, but all unit tests use offline pretend servers and commands (`test/helpers/fake*.ts`, including `fakeGemini.ts`, `fakeOpenAi.ts`, `fakeAnthropic.ts`, `fakeOllama.ts`, `fakeClaude.ts`, `fakeClaudeApp.ts` and `fakeChatEndpoint.ts`), never a real model.

## 3. What we support

| Spec part | Status |
| --- | --- |
| `factory.yaml`, workers, stages, blueprint edges (`to`, `when`), prompts as files | supported |
| Harness type | two: `ollama` and `claude-code`; others refused |
| `networkPolicy` | written down, not enforced |
| `hooks`, `mcpServers`, `cloudProviders`, `integrations`, `scorerDefaults`, blueprint `gates` and nested blueprints | refused |
| `skills/`, `webhooks/`, `scorers/`, `benchmarks/`, `automations/`, `runners/` folders | refused when they hold files |
| `x-` keys on a stage (`x-checks`, `x-max-turns`, `x-token-budget`, `x-claude-token-budget`, `x-timeout-minutes`, `x-read-only`, `x-code-facts`) and on `workerDefaults` (`x-claude-code`) | our extensions |

Scorers (a model grades finished runs) and benchmarks (replay tasks at fixed commits) are not built; see [`../backlog.md`](../backlog.md).

## 4. History

Milestone 1 (a fixed flow on each student's computer, one Gemini call per ticket, an issue form) was replaced in stages: definition files and a schema test; the runtime core; the GitHub workflow with status labels, `/factory` comments and CI started by hand on the new branch; then simplification (Ollama as the only provider, routing reduced to ready or needs info, the issue comment built from facts, spec files kept apart from TypeScript); then a run of small-model fixes that became the extensions (edit tool, syntax gate, verify gate, auto-format, edit-cycle guard, installed packages, text tool calls) and automatic retry. Pull requests 60 to 68 then added read-before-edit, the spec stage rounds 1 and 2 (code facts, plain specs, `spec-aim` and `acceptance-test-matches-spec`), Claude Code subscription mode as the default (`FACTORY_AGENT=claude`), and hosted models (`gemini`, `openai`, `grok`) in the agent loop. `git log -- factory-runtime` has each pull request.
