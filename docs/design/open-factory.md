# Design proposal: rebuild the factory on the Open Factory Spec

Status: **approved by the owner (2026-12-14) and built.** The factory is described by the Open Factory Spec files in `factory/`, run by `factory-runtime/` (`npm run open-factory`), and started on GitHub by `.github/workflows/factory.yml` on the owner's own computer. The old milestone 1 factory (`npm run factory`) is deleted. Sections 2 to 5 below were rewritten to describe what is built; decisions that no longer hold are marked **(replaced)** and say what replaced them.

Like the other design files, this one is written for students. Every abbreviation is spelled out the first time it appears.

## 1. Why we are doing this

Milestone 1 worked, but only for us: its whole flow was hard-coded in TypeScript, it talked to one model provider, and every ticket had to contain test code. The owner decided to rebuild it on the **Open Factory Spec**, an open, declarative file format for software factories published by Warp under the MIT License.

- **Spec repository:** <https://github.com/warpdotdev/open-factory-spec>
- **Version we target:** `0.2.0`, pinned to commit `cc7327b088b68f45a84b41153f2b9d6882b5b4cd` (14 December 2026). The spec is young and changes often, so we pin a commit and upgrade on purpose.

What we gain:

1. **Portability.** The factory becomes a set of YAML and Markdown files. The same files can be copied into another repository, and any runtime that follows the spec can run them.
2. **Any model.** Each worker names its harness (the agent program) and model. Today every worker uses our Ollama harness (OF5).
3. **Isolation.** Work runs in a separate git worktree on its own branch, never in the student's own files.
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

### OF3. Runs happen on the owner's own computer **(replaced)**

- **Decision:** we first planned GitHub Codespaces (a ready-made computer in the browser) and GitHub-hosted runners. Neither was built. A run is started by `.github/workflows/factory.yml` on a **self-hosted runner** (a GitHub Actions program on the owner's own PC), next to a local Ollama.
- **Why:** a local model needs the local graphics hardware and memory, costs nothing and needs no key; hosted runners cannot reach it.
- **What we gave up:** the PC must be on with the runner running, and the runner executes workflow files as the owner, so the repository should be private and only trusted people can start a run (OF9). The normal CI (`ci.yml`) stays on GitHub's Ubuntu machines.

### OF4. No runner image, no devcontainer **(replaced)**

- **Decision:** the spec's `runners/` and `automations/` folders are not used and their files are deleted. What starts a run is the workflow, `.github/workflows/factory.yml` (a new issue, the `factory` label, or a `/factory` comment, decided by `factory-runtime/trigger.ts`). There is no `.devcontainer` and no custom image.
- **Why:** the runtime does not honour what it cannot enforce (OF1), and the self-hosted runner makes a runner definition meaningless.
- **What we gave up:** the factory is less portable than a full spec tree; another runtime would need its own trigger.

### OF5. One harness: our own Ollama agent loop **(replaced)**

- **Decision:** we first planned three harnesses (Claude Code, Codex, Gemini). The factory now has **one**: our own agent loop, `factory-runtime/agent.ts`, calling a local **Ollama** with `qwen2.5-coder:14b`. The Gemini, Claude and Codex harness code, the backup model, the quota handling and the process-tree killer are deleted. The model is named once, in `workerDefaults` in `factory/factory.yaml`. Requests use `temperature: 0`, so the same issue gives the same result each run. The RAG app itself can still use Gemini, OpenAI, Claude or Ollama; the factory does not.
- **Why:** it is free, needs no key, has no daily limit and works offline; far less code to maintain.
- **What we gave up:** a local 14-billion-parameter model is slower and weaker than a hosted one, so tickets must be small and the checks do the judging.

### OF6. No approval step for the test; strict rules keep it honest instead

- **Decision:** the generated test is **not** sent to a person for approval. The run goes straight from writing the test to implementing the feature. To stop the model grading its own homework, these rules apply, and the test writer's instructions (`workers/test-writer/worker.md`) state them plainly:
  - **Never write a test that passes in order to avoid writing a good test.** A test exists to prove the feature works; a test that is easy to pass proves nothing.
  - Every Given / When / Then line in the ticket becomes at least one real check (`expect(...)`) on the behaviour it describes. No empty tests, no tests that only check that something "is defined", no skipped tests.
  - The test must **fail** before the feature exists (OF8).
  - The test is written by a **separate worker**, from the ticket alone, before any feature code exists. The implementer cannot change it afterwards (OF7).
- **Why:** the owner decided tickets need no human step before implementation. These rules keep the test an independent, demanding judge without one.
- **What we gave up:** nobody reads the test before the feature is built. A weak test is caught later: by the person reviewing the pull request, which shows the test first, and by scorers in phase 5.

### OF7. Our automatic checks stay, and are renamed "checks"

- **Decision:** after implementation, the runtime itself runs typecheck, lint, test and build (`npm run verify`), confirms the locked test was not changed, and enforces the protected-path rules. The model cannot skip these. They are declared in the factory definition under an `x-checks` extension field (the spec allows extra fields that start with `x-`); the code for each is one small file in `factory-runtime/extensions/` (`token-budget`, `files-changed`, `acceptance-test`, `protected-paths`, `compile-gate`, plus `repeated-call-nudge` for the agent loop). What milestone 1 called "gates" is renamed **checks**, because "gate" now means a human approval.
- **Why:** the spec mostly trusts the agent to run tests. Fixed checks are what make the result trustworthy, and they are the part of milestone 1 worth keeping.
- **What we gave up:** another runtime that reads our files would ignore `x-checks` (that is how extensions work), so on that runtime the checks would have to live in the agent's instructions.

### OF8. The test must fail before the feature exists

- **Decision:** after the test is written, and before implementation starts, the runtime runs it once and requires it to **fail**. A test that already passes proves nothing and is sent back to the test writer.
- **Why:** milestone 1 never checked this.
- **What we gave up:** one extra test run per ticket (seconds).

### OF9. Security rules

- **Trusted authors only.** Runs start only for issues by the owner, organization members or collaborators, as today. A separate worktree limits damage, but untrusted instructions are still untrusted.
- **No secrets.** The factory needs no API key: its model is local. Checks run in a scrubbed environment (only a short allowed list of variables), so nothing secret reaches code the model wrote.
- **Narrow tokens.** The GitHub token in a run may only write issues, pull requests and branches named `factory/*`.
- **Network policy.** `factory.yaml` lists the hosts a run needs (GitHub and the npm registry; Ollama is on localhost). The runtime does not enforce it yet, so it is documentation, not protection.
- **MCP servers.** MCP (Model Context Protocol) servers give an agent extra tools. None are enabled at first; each one added later goes only to the worker that needs it.

## 3. How a run works

```text
Issue written in plain words (opened by a trusted person, labelled `factory`, or commented `/factory`)
  └─ GitHub Actions job on the owner's self-hosted runner
       └─ factory-runtime/run.ts: check the spec files, read the ticket, make a worktree
            1. triage       ready (and write the spec), or needs info? (needs info: comment the questions and stop)
            2. write-tests  test writer turns the description into test/acceptance/issue-N.test.ts
                            runtime: the test must FAIL today (OF8); it is committed and locked
            3. implement    implementer edits src/ (and may add new tests)
                            checks: token budget, files changed, protected paths,
                            locked test unchanged, verify (OF7)
            4. handoff      runs only after success: the model's short summary
       └─ workflow: push `factory/issue-N`, open a draft pull request ("Closes #N") only if the run
          finished, comment on the issue, set one status label, start `ci.yml` on the branch
```

**The spec stage (decision, extends triage).** Triage is also the spec stage, so one stage decides "needs info". Reason: the 14B model cannot plan or explore; run 13 (plain issue plus a hand-written "Where to change it" section) passed every stage, run 14 (plain issue only) failed because the model never read `src/server.ts`, assumed Express and invented functions, and the test writer invented exact strings. A separate `spec` stage would have meant two places that can say "needs info". Flow: code gathers the facts (`extensions/code-facts.ts`, `x-code-facts: true`: source files with exported signatures, the files the ticket points at in full, which tests pin exact output), the model writes the spec (`stages/triage.md`) or asks plain questions, the spec is added to the prompts of write-tests and implement, the comment shows facts then spec (labelled as model-written), and `extensions/acceptance-matches-spec.ts` (check `acceptance-test-matches-spec`) fails a test that asserts an exact string or status code found in neither the issue nor the spec. The filer is never asked about code.

**Routing is simple.** Triage decides only ready or needs info. Ready goes write-tests, implement, handoff, always in that order. There is no `NEXT:` line in the model's answer and no `x-on-check-failure`: a stage fails when its checks still fail after the second try, or when the agent's own final compile check still finds problems after 2 repairs ("giving up"). Whenever any stage fails, the run ends as *failed* and that stage's files are thrown away. Handoff is never reached after a failure, so its prompt never has to talk about failure.

**The issue comment is built in code from facts**, not written by the model: a Result line, a Path line, a table of the stages, the checks, the changed files, any thrown-away files ("Thrown away (<stage> failed): <files>"; a failed stage keeps its token counts and lists its checks, including a failed `compile` check), "No pull request was opened" unless the run finished, and last a section headed "Summary written by the model (not checked)".

**Labels:** `factory: done` (a pull request was opened), `factory: needs info` (only when triage says the ticket is not ready), `factory: failed` (checks failed, the factory crashed, or it refused something). Setting one removes the others.

**No automatic retry.** The `factory-retry.yml` workflow and `retry.ts` were removed. A run starts only from a new issue, the `factory` label, a `/factory` comment, an edit of a `needs info` issue, or the *Run workflow* button.

Nothing is stored outside Git and GitHub: the locked test is committed on the branch `factory/issue-N`, and the issue holds the conversation.

## 4. The files

`factory/` holds **only** what the Open Factory Spec asks for. `factory-runtime/` holds all the TypeScript that runs it, so the runtime could later be reused in other repositories. What we added beyond the spec lives in `factory-runtime/extensions/`, one file each, and is switched on in `factory.yaml` with `x-` keys (the spec ignores them).

```text
factory/
  factory.yaml                      schemaVersion, repository, workerDefaults, blueprint
  stages/triage.md                  stage prompts
  stages/write-tests.md
  stages/implement.md
  stages/handoff.md
  workers/foreman/worker.md         coordinates the blueprint (triage and handoff)
  workers/test-writer/worker.md     writes the acceptance test
  workers/implementer/worker.md     writes the feature
factory-runtime/
  run.ts        the short main path       stage.ts      runs one stage and its checks
  worktree.ts   the git work             harness.ts    starts the agent for a stage
  agent.ts      the Ollama agent loop     report.ts     comment, labels, pull request text
  checks.ts, gates.ts, guard.ts, events.ts, ticket.ts, trigger.ts, usage.ts, agent-log.ts
  spec.ts, support.ts, spec-schemas/0.2.0/   the spec check (schemas copied unchanged, never edited)
  extensions/   token-budget, files-changed, acceptance-test, protected-paths,
                compile-gate, verify-gate, edit-cycle-guard, read-before-edit,
                installed-packages,
                syntax-gate, auto-format, repeated-call-nudge   (our additions; each file says why)
.github/workflows/factory.yml       runs factory-runtime on the self-hosted runner
```

The blueprint in `factory/factory.yaml` (shortened; the file holds the real limits and comments):

```yaml
schemaVersion: "0.2.0"
name: moonbeam-factory
workerDefaults:
  harness: { type: ollama, model: qwen2.5-coder:14b }
blueprint:
  worker: foreman
  start: { to: triage }
  stages:
    triage:
      worker: foreman
      prompt: { file: stages/triage.md }
      x-code-facts: true
      x-read-only: true
      to:
        - stage: write-tests
          when: The ticket is ready.
        - stage: end
          when: The ticket is incomplete or out of scope.
    write-tests:
      worker: test-writer
      prompt: { file: stages/write-tests.md }
      to: implement
    implement:
      worker: implementer
      prompt: { file: stages/implement.md }
      x-checks: [token-budget, files-changed, protected-paths, locked-test-unchanged, verify]
      to: handoff
    handoff:
      worker: foreman
      prompt: { file: stages/handoff.md }
      x-read-only: true
      to: end
```

Read `factory/factory.yaml` itself for the exact current shape.

## 5. What we support

| Spec part | Status |
| --- | --- |
| `factory.yaml`, workers, stages, blueprint | supported |
| Blueprint `gates` (human approval) | supported by the runtime, not used by our blueprint (OF6) |
| Harness type | one: our own `ollama`; other types refused |
| Automations and runners | not used (OF4); files deleted |
| `networkPolicy` | written down, not enforced |
| MCP servers, hooks, webhooks | refused |
| Scorers (a model grades finished runs) and benchmarks (replay tasks at fixed commits) | planned, not built |

## 6. History (one pull request each)

0. **This design**, approved by the owner.
1. **Definition files** in `factory/` plus a test that validates them against the pinned spec schemas.
2. **Runtime core** in `factory-runtime/`: read the tree, refuse unsupported fields, run the blueprint stage by stage, run the checks.
3. **GitHub Actions workflow** (`factory.yml`) on a self-hosted runner, with status labels, `/factory` comments and `ci.yml` started on the new branch with `workflow_dispatch` (pull requests opened with `GITHUB_TOKEN` start no workflows). `branchProblems` in `checks.ts` checks every file the whole run committed before the run can count as finished.
4. **Simplification (pull requests 41 to 47):** milestone 1 deleted; Ollama as the only provider; routing reduced to ready or needs info; the comment built from facts; our additions moved to `factory-runtime/extensions/`; spec files kept apart from TypeScript; automatic retry removed for now.
5. **Later:** scorers and benchmarks.

## 7. What happened to milestone 1

Reused, moved into `factory-runtime/`: ticket parsing (without the test field), the protected-path guard, the checks (today's gates), the event log, tracing spans, the offline fake model. Deleted: the fixed flow, the single model call and its SEARCH/REPLACE format, the issue form and the `npm run factory` command.

## 8. Decided by the owner

- **Folder layout:** `factory/` holds only spec files; the TypeScript lives in `factory-runtime/`.
- **Ollama:** it is the factory's only model provider. The bakery app may still use Gemini (its default), but its tests and the factory's tests use fake servers (`test/helpers/fakeGemini.ts`, `fakeOllama.ts`), never a real model.
- **Schema checking:** **Ajv**, as a development-only dependency, validates every file in `factory/` against the spec's own pinned JSON Schema files. Zod cannot read them (Zod 4.6's `z.fromJSONSchema` does not support the if/then rules the spec uses). Zod still checks our own data.
