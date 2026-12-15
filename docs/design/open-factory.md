# Design proposal: rebuild the factory on the Open Factory Spec

Status: **approved by the owner (2026-12-14). Phases 1 and 2 are built** (the definition files in `factory/`, their schema check, and the runtime core that runs them on this computer); later phases are not built yet. **Which factory is current:** the factory is being rebuilt on this spec. The new runtime (`npm run open-factory`, in `factory-runtime/`) now runs the spec files, but it is a first core and has never been run for real; the milestone 1 factory (`npm run factory`, described in [`factory.md`](factory.md)) still works beside it. The Open Factory Spec design is the direction.

Like the other design files, this one is written for students. Every abbreviation is spelled out the first time it appears.

## 1. Why we are doing this

Milestone 1 works, but only for us: its whole flow is hard-coded in TypeScript, it talks to one model provider, it runs on the student's own computer, and every ticket must contain test code. The owner decided to rebuild it on the **Open Factory Spec**, an open, declarative file format for software factories published by Warp under the MIT License.

- **Spec repository:** <https://github.com/warpdotdev/open-factory-spec>
- **Version we target:** `0.2.0`, pinned to commit `cc7327b088b68f45a84b41153f2b9d6882b5b4cd` (14 December 2026). The spec is young and changes often, so we pin a commit and upgrade on purpose.

What we gain:

1. **Portability.** The factory becomes a set of YAML and Markdown files. The same files can be copied into another repository, and any runtime that follows the spec can run them.
2. **Any model.** Each worker names its harness (the agent program) and model. We support three from the start.
3. **Isolation.** Work runs in a sandbox in the cloud, not on the student's computer.
4. **A shared vocabulary.** Workers, stages, gates, automations, runners and scorers mean the same thing here as in the wider industry.

## 2. Decisions

Each decision lists what we gave up, as in `factory.md`.

### OF1. Follow the spec as closely as we can, and reject what we cannot honour

- **Decision:** the factory definition is a real Open Factory Spec tree (`schemaVersion: "0.2.0"`) and is validated against the spec's own JSON Schemas. Our runtime supports a subset of the spec. Anything outside that subset makes the run stop with a clear message before any work starts, because the spec says a runtime must reject a configuration it cannot enforce.
- **Why:** half-supporting a field (reading it and quietly ignoring it) would make the files look portable when they are not.
- **What we gave up:** some valid spec files will be refused by our runtime. The refusal message names the unsupported field.

### OF2. Tickets are plain language: no code in a GitHub issue

- **Decision (updated in phase 3):** a ticket is an ordinary GitHub issue: any title, any free-form body, no issue form, no required headings, no Given / When / Then. The first version of this decision kept a form with Summary, Usage example, Acceptance criteria and so on; phase 3 removed the form because the owner writes issues in plain words. The triage stage decides whether the issue has enough detail and, if not, lists what is missing; the factory posts that list as a comment on the issue. The test writer derives the acceptance checks from the plain description.
- **Why:** people who file issues do not write code. This matches the spec, where a task is a prompt plus success criteria written in prose.
- **What we gave up:** the test is no longer written by an independent person. Decision OF6 sets the rules that keep it honest.

### OF3. Codespaces is the recommended way to work on the factory

- **Decision:** the repository gets a dev container definition (`.devcontainer/devcontainer.json`): Node 26, the GitHub command line (`gh`) and the project's dependencies. To write tickets, run and change the factory, students open the repository in **GitHub Codespaces** (a ready-made computer in the browser) and install nothing. Running the bakery app itself stays local (see the Ollama point below). Installing everything locally stays documented as the fallback.
- **Why:** the fewer things a student downloads, the fewer setups break.
- **What we gave up:** personal GitHub accounts get about 120 free Codespaces core hours a month (about 60 hours on the smallest machine); organization accounts get none. Students should set a $0 spending limit.
- **Ollama is optional:** the bakery app now uses Gemini by default; **Ollama** (the local model server) is only needed with `LLM_PROVIDER=ollama`, and is too slow in a small Codespace without a graphics processor. Codespaces is for the factory, which does not need Ollama (section 8).

### OF4. Runners are GitHub Actions jobs using the same container image

- **Decision:** the spec's `runners/linux.yaml` names a Docker image. Factory runs execute as **GitHub Actions** jobs inside that image. The image is built from the same dev container definition as Codespaces, so the student's environment and the factory's sandbox are identical.
- **Why:** GitHub Actions is free for public repositories, already holds our continuous integration (CI), keeps secrets out of files, and gives each run a fresh, throwaway machine.
- **What we gave up:** runs need GitHub. There is no offline factory any more (tests stay fully offline).

### OF5. Three harnesses: Claude Code, Codex and Gemini

- **Decision:** the runtime supports the spec harness types `claude-code` (Anthropic's Claude Code), `codex` (OpenAI's Codex command line) and `gemini` (Google's Gemini command line). Each runs headless, without a person at the keyboard. The default is `gemini`, because it has a free tier; Claude Code and Codex are optional and are chosen per worker when someone wants them. Each worker may choose its own harness and model, as the spec allows, so plugging in another model later means editing one worker file, not the runtime.
- **One Gemini model everywhere:** `workerDefaults.harness.model` in `factory/factory.yaml` is the same string as `GEMINI_CHAT_MODEL` in `src/providers/gemini.ts` (currently `gemini-3.5-flash-lite`), so the app and the factory call the same model. A YAML file cannot import a TypeScript constant, so **the two must be changed together** (the milestone 1 default in `factory/llm.ts` and `.env.example` too).
- **Why:** the factory should work with any model; these three cover the major providers, and all three name `claude-code`, `codex` and `gemini` as example harness types in the spec.
- **What we gave up:** Claude Code and Codex need a paid key or subscription. A harness the runtime does not know is refused (OF1).

### OF6. No approval step for the test; strict rules keep it honest instead

- **Decision:** the generated test is **not** sent to a person for approval. The run goes straight from writing the test to implementing the feature. To stop the model grading its own homework, these rules apply, and the test writer's instructions (`workers/test-writer/worker.md`) state them plainly:
  - **Never write a test that passes in order to avoid writing a good test.** A test exists to prove the feature works; a test that is easy to pass proves nothing.
  - Every Given / When / Then line in the ticket becomes at least one real check (`expect(...)`) on the behaviour it describes. No empty tests, no tests that only check that something "is defined", no skipped tests.
  - The test must **fail** before the feature exists (OF8).
  - The test is written by a **separate worker**, from the ticket alone, before any feature code exists. The implementer cannot change it afterwards (OF7).
- **Why:** the owner decided tickets need no human step before implementation. These rules keep the test an independent, demanding judge without one.
- **What we gave up:** nobody reads the test before the feature is built. A weak test is caught later: by the person reviewing the pull request, which shows the test first, and by scorers in phase 5.

### OF7. Our automatic checks stay, and are renamed "checks"

- **Decision:** after implementation, the runtime itself runs typecheck, lint, test and build (`npm run verify`), confirms the locked test was not changed, and enforces the protected-path rules. The model cannot skip these. They are declared in the factory definition under an `x-checks` extension field (the spec allows extra fields that start with `x-`). What milestone 1 called "gates" is renamed **checks**, because "gate" now means a human approval.
- **Why:** the spec mostly trusts the agent to run tests. Fixed checks are what make the result trustworthy, and they are the part of milestone 1 worth keeping.
- **What we gave up:** another runtime that reads our files would ignore `x-checks` (that is how extensions work), so on that runtime the checks would have to live in the agent's instructions.

### OF8. The test must fail before the feature exists

- **Decision:** after the test is written, and before implementation starts, the runtime runs it once and requires it to **fail**. A test that already passes proves nothing and is sent back to the test writer.
- **Why:** milestone 1 never checked this.
- **What we gave up:** one extra test run per ticket (seconds).

### OF9. Security rules

- **Trusted authors only.** Runs start only for issues by the owner, organization members or collaborators, as today. The sandbox limits damage, but untrusted instructions are still untrusted.
- **Secrets by name.** `factory.yaml` lists secret **names** (`GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`); the values live in the repository's GitHub Actions secrets. GitHub does not give these secrets to workflows started from forks.
- **Narrow tokens.** The GitHub token in a run may only write issues, pull requests and branches named `factory/*`.
- **Network policy.** Each worker's `networkPolicy` allows only the hosts it needs (its model provider, GitHub, the npm registry). This limits what a tricked agent (prompt injection through issue text) could send out.
- **MCP servers.** MCP (Model Context Protocol) servers give an agent extra tools. None are enabled at first; each one added later goes only to the worker that needs it.

## 3. How a run works

```text
Issue written in plain words and labelled `factory`
  └─ label "factory" added by a trusted person
       └─ automation: GitHub Actions job starts in the runner image
            └─ foreman: blueprint begins
                 1. triage       is the ticket complete and in scope? (else: comment and stop)
                 2. write-tests  test writer turns Given/When/Then into test/acceptance/issue-N.test.ts
                                 runtime: the test must FAIL today (OF8)
                                 the test is committed and locked
                 3. implement    implementer edits src/ (and may add new tests)
                                 runtime checks: verify + locked test unchanged + protected paths (OF7)
                 4. handoff      draft pull request "Closes #N", summary comment on the issue
```

One GitHub Actions job runs the whole blueprint. Nothing is stored outside Git and GitHub: the locked test is committed on the branch `factory/issue-N`, and the issue holds the conversation. A failed check or a refusal becomes a comment on the issue, so a run is always visible on GitHub (milestone 1 left no trace there).

## 4. The files

The spec tree lives in `factory/` (the definition: what the factory is). The code that runs it moves to `factory-runtime/` (the runtime: how any spec tree is run), so the runtime could later be reused in other repositories.

```text
factory/
  factory.yaml                      schemaVersion, repository, workerDefaults, secrets, blueprint
  stages/triage.md                  stage prompts
  stages/write-tests.md
  stages/implement.md
  stages/handoff.md
  workers/foreman/worker.md         coordinates the blueprint
  workers/test-writer/worker.md     writes the acceptance test from the criteria
  workers/implementer/worker.md     writes the feature
  automations/intake/automation.md  trigger: issue labelled "factory"
  runners/linux.yaml                the Docker image built from .devcontainer/
factory-runtime/                    our runtime (TypeScript), reused from milestone 1 where possible
.devcontainer/devcontainer.json     Codespaces and runner image
.github/workflows/factory.yml       runs factory-runtime for the two automations
```

A first draft of the blueprint in `factory.yaml`:

```yaml
schemaVersion: "0.2.0"
name: moonbeam-factory
repositories:
  - owner: nietzschean-can1ne
    name: rag-software-factory
codeForges: [github]
secrets: [GEMINI_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY]
workerDefaults:
  harness:
    type: gemini
    model: gemini-3.5-flash-lite
    auth: { source: secret, secretName: GEMINI_API_KEY }
  runner: linux
blueprint:
  worker: foreman
  start:
    to: triage
  stages:
    triage:
      worker: foreman
      prompt: { file: stages/triage.md }
      outputs: "'ready' or a list of what the ticket is missing."
      to:
        - stage: write-tests
          when: The ticket is ready.
        - stage: handoff
          when: The ticket is incomplete or out of scope.
    write-tests:
      worker: test-writer
      prompt: { file: stages/write-tests.md }
      outputs: The locked acceptance test file.
      to: implement
    implement:
      worker: implementer
      prompt: { file: stages/implement.md }
      outputs: The changed files and the check results.
      x-checks: [verify, locked-test-unchanged, protected-paths]
      to: handoff
    handoff:
      worker: foreman
      prompt: { file: stages/handoff.md }
      to: end
```

This draft validates against the pinned `factory.schema.json` (checked with Ajv while writing this document). Worker, automation and runner files are drafted and validated in phase 1.

## 5. What we support, and when

| Spec part | Plan | Phase |
| --- | --- | --- |
| `factory.yaml`, workers, stages, blueprint | supported | 1-2 |
| Blueprint `gates` (human approval) | supported by the runtime, not used by our blueprint (OF6) | 2 |
| Harness types `claude-code`, `codex`, `gemini` | supported; other types refused | 2 |
| Automations: GitHub `issue_labeled` | supported; other providers and cron refused | 3 |
| Runners: Linux with `dockerImage` | supported (GitHub Actions); macOS and Windows refused | 3 |
| Secrets by name, `networkPolicy` | supported | 3 |
| MCP servers | refused at first; added per worker when needed | later |
| Hooks | refused at first (our checks are `x-checks`) | later |
| Webhooks | refused | later |
| Scorers (a model grades finished runs) | planned | 5 |
| Benchmarks (replay tasks at fixed commits) | planned | 5 |

## 6. Phases (one pull request each, `main` keeps working)

0. **This design**, approved by the owner. Also: close PR #5 and carry its useful parts (blank issues off, `CONTRIBUTING.md`, the guide link) into phase 4.
1. **Definition files** in `factory/` plus a test that validates them against the pinned spec schemas. Nothing runs them yet. **Built:** `factory/factory.yaml`, `stages/`, `workers/` (foreman, test-writer, implementer), `automations/intake/`, `runners/linux.yaml`; `factory-runtime/spec.ts` checks them with Ajv and the spec's cross-file rules; `test/factory-spec.test.ts`.
2. **Runtime core** in `factory-runtime/`: read the tree, refuse unsupported fields, run the blueprint stage by stage, run the checks, call the three harnesses. Tested offline with a fake harness, as today. **Built:** `support.ts` (the supported subset; anything else stops the run), `ticket.ts` (plain-language tickets), `harness.ts` (Claude Code, Codex and Gemini command lines and keys), `checks.ts` (the `x-checks`: test written, test real, test fails first, protected paths, locked test unchanged, verify), `run.ts` (`npm run open-factory -- <issue> --unsandboxed`). Each stage with checks gets one more attempt with the failure as feedback; when it still fails, `x-on-check-failure` names the stage to go to (handoff). An agent that names its next stage ends its answer with `NEXT: <stage>`. Until phase 3, runs are on the person's computer: runners and `networkPolicy` are not enforced, which is why the command needs `--unsandboxed`.
3. **Cloud (status: workflow built, first run pending):** `.github/workflows/factory.yml` starts when the `factory` label is added to an issue, and runs `factory-runtime/run.ts` on a GitHub-hosted `ubuntu-latest` machine (a fresh virtual machine per run, which is the sandbox; the runtime does not need `--unsandboxed` when `GITHUB_ACTIONS=true`). It then pushes `factory/issue-N`, opens a draft pull request ("Closes #N" plus the handoff report), comments the result on the issue (also when triage hands back or checks fail, with no pull request in those cases), and uploads `.factory/runs/issue-N/` as an artifact. Retries and status (built with this phase): after each run the workflow sets one label, `factory: done`, `factory: needs info` or `factory: failed` (`statusLabel` in `report.ts`, written to `.factory/runs/issue-N/result.json`). Besides the label, the workflow starts on an edit of a `factory` + `factory: needs info` issue, a `/factory` comment by a trusted person (`trigger.ts` decides), the *Run workflow* button, and, through `factory-retry.yml`, on every push to `main` for `factory: failed` issues (at most 3 automatic tries, counted by a hidden marker in the factory's own issue comment, `retry.ts`). `harness.ts` retries model calls that fail with HTTP 429 or a network error twice. Because pull requests opened with `GITHUB_TOKEN` do not start `pull_request` workflows, the workflow starts `ci.yml` on the new branch with `workflow_dispatch` (the checks then show on the pull request, same commit). Safeguards: `branchProblems` in `checks.ts` checks every file the whole run committed (stages without checks, such as handoff, included) before the run can count as finished, and dispatched CI runs get no `GEMINI_API_KEY`, so model-written branch code never runs with the key. Secrets: `GEMINI_API_KEY` required, `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` optional. Not done yet: the dev container, a custom runner image, and `networkPolicy` enforcement (the runner is a plain GitHub-hosted machine, so outbound network is not restricted).
4. **Guide and contribution docs**, `CONTRIBUTING.md`, rewritten guide and README section 11, AGENTS.md. Milestone 1 code is removed here.
5. **Scorers and benchmarks.**

## 7. What happens to milestone 1

Reused, moved into `factory-runtime/`: ticket parsing (without the test field), the protected-path guard, the checks (today's gates), the event log, tracing spans, the offline fake model. Replaced: the fixed flow in `run.ts`, the single model call in `agent.ts` and `llm.ts` (now harnesses), and running on the student's computer.

## 8. Decided by the owner

- **Folder layout:** `factory/` is the spec's Factory root, laid out exactly as the spec's directory tree (`factory.yaml`, `stages/`, `workers/`, `automations/`, `runners/`, and later `skills/`, `webhooks/`, `scorers/`, `benchmarks/`). It holds only spec files. The TypeScript that runs it lives in `factory-runtime/`.
- **Ollama and Codespaces:** the bakery app uses Gemini by default; Ollama is optional and runs **locally** if a student chooses it. Codespaces is the recommended place to work on and run the **factory**, which never needs Ollama (its tests use a fake Gemini server, `test/helpers/fakeGemini.ts`). The dev container therefore does not install Ollama.
- **Schema checking:** **Ajv**, as a development-only dependency, validates every file in `factory/` against the spec's own pinned JSON Schema files. Zod cannot read them (Zod 4.6's `z.fromJSONSchema` does not support the if/then rules the spec uses). Zod still checks our own data: tickets and model replies.

