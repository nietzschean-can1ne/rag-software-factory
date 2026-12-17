# The software factory: a student guide

## Start here: build a feature by opening an issue

This is the way to use the factory. You write an ordinary GitHub issue, and GitHub hands the job to a small program (the **runner**) that you keep on your own computer. The runner starts the factory, the factory asks the AI model on your computer (Ollama) to write the change, and a draft pull request comes back. Nothing is paid for and no API key (a secret password for an online service) is needed.

```
you open an issue  ->  GitHub  ->  runner on your computer  ->  factory + Ollama  ->  draft pull request
```

The runner is like a game client talking to a game server: it holds a connection open to GitHub, and when a job is waiting GitHub sends it down that connection. GitHub never connects into your computer, and your computer must be switched on, with the runner running, for a job to start.

## Set up your factory (once)

1. **Get your own copy of the repository.** Clone (download) the project, create a new empty repository on your own GitHub account (private is recommended), and push to it:

   ```
   git clone https://github.com/<owner>/<project>.git moonbeam
   cd moonbeam
   git remote set-url origin https://github.com/<you>/<your-repo>.git
   git push -u origin main
   ```

   You create issues in **your** repository, not in the original.
2. **Install Ollama** (the program that runs AI models on your own computer) from <https://ollama.com>, start it, and download the model the factory uses:

   ```
   ollama pull qwen2.5-coder:14b
   ```

   The model is a few gigabytes. Ollama listens at `http://localhost:11434`; the first step of every run checks that it answers and that the model is there, and says exactly what to fix if not.
3. **Install the tools the runner needs:** Node.js 26 (run `node --version` to check), Git (on Windows, Git for Windows, which also provides `bash`) and the GitHub command line, `gh` (<https://cli.github.com>), which the workflow uses to open the pull request and comment on the issue.
4. **Add a self-hosted runner** (a runner that you host yourself). In your repository on GitHub open **Settings → Actions → Runners → New self-hosted runner**, choose your operating system, and run the commands GitHub shows, one by one, in a new folder **outside** the project. When the `config` command asks for a runner group, name or labels, press Enter to accept the defaults. Then start it:
   - Windows: `run.cmd`
   - macOS or Linux: `./run.sh`

   Leave that window open. It prints "Listening for Jobs" when it is ready, and the runner shows as **Idle** in **Settings → Actions → Runners**. To keep it running without a window, install it as a service (a program the operating system keeps running): on Windows run `config.cmd` again and answer `Y` to "run as service", or use `svc.cmd install` then `svc.cmd start`; on macOS or Linux run `sudo ./svc.sh install` then `sudo ./svc.sh start`.
5. **Allow the pull request.** In **Settings → Actions → General → Workflow permissions**, choose **Read and write permissions** and tick **Allow GitHub Actions to create and approve pull requests**. Without it the factory cannot open its pull request.
6. **Create the `factory` label** (a coloured tag on an issue), with `gh label create factory --description "Build this issue with the software factory" --color 5319e7` or **Issues → Labels → New label**.

**Keep your runner safe.** A self-hosted runner runs the repository's workflow files on your own computer, so anyone who can make it run something can run commands as you. Because of that:

- Use a **private** repository, and do not add collaborators you do not trust. (In a public repository, **Settings → Actions → General → Fork pull request workflows** should require approval for everyone.)
- The factory workflow starts only for trusted people: the repository owner, organization members and collaborators (a stranger's new issue, comment or label starts nothing), and the checks in `ci.yml` always run on GitHub's own computers, never on your runner.
- Only add a runner to a repository you own. Remove it (**Settings → Actions → Runners**) when you stop using it.


**Each time you want a feature:**

1. **Write an issue in plain words.** Open **Issues → New issue**, give it a short title, and describe what you want: what should be different in the bakery assistant, how you would see it or use it, and how you would know it works. Examples with real wording help ("when I ask *Do you sell gluten-free bread?* the answer should mention the rice loaf"). Do not write code. Only people with write access to the repository (the owner, members and collaborators) may write tickets the factory accepts.
2. **Start it.** Opening the issue is enough when you are the repository owner, a member or a collaborator. You can also add the `factory` label later, or comment exactly `/factory`, to run it again. Only people with write access can do these, so a stranger cannot start a run on your computer.
3. **Watch the run.** Look at your runner window (it prints `Running job`), then open the repository's **Actions** tab and click the **Factory** run for your issue. Each step is listed: check Ollama, install, run the factory, push, comment. The first step fails with a plain message if Ollama is not running or the model is not pulled.
4. **Read the result on the issue.** The comment is built by the factory's own code from facts it measured, not written by the model. It starts with a **Result** line and a **Path** line (which stages ran), then a table of the stages, the checks, the changed files and any files the factory **threw away** (a stage's edits are thrown away when its checks still fail after the second try). Unless the run finished it says "No pull request was opened". The last part is headed "Summary written by the model (not checked)". There are three outcomes:
   - **Done:** a link to a **draft pull request** (a proposed change that is not ready to merge yet) whose description starts with `Closes #N`. Its automatic checks (the CI, continuous integration, workflow) start on the branch `factory/issue-N`, on Ubuntu only. Read the changes, then mark it ready and merge it yourself if you agree.
   - **Needs info:** triage (a first read of the ticket) decided the ticket is not ready and lists what is missing. Edit the issue; the factory runs again by itself.
   - **Failed:** a check failed, the factory crashed, or it refused something. The comment names the check and what went wrong. No pull request is opened. The run's event log, attached to the run on the Actions page (artifact `factory-issue-N`), has the details.

### What the factory adds to your ticket: facts and a spec

You never name files or functions. Before triage answers, the factory reads the code itself (source files, their functions, and which existing tests pin exact output). Triage then either asks you **plain questions** (label `factory: needs info`; answer them in the issue and the factory runs again) or writes a **spec**. The comment on your issue shows the facts the code found, then the spec, marked "written by the model, not checked". If the test writer later asserts a message or status code that is in neither your issue nor the spec, the `acceptance-test-matches-spec` check fails it. So if you care about an exact message or status code, say it in the issue; if you do not, the spec will not invent one. Why this exists and the data flow: README, "The spec stage".

### Status labels and running again

After every run the issue has exactly one status label (the others are removed):

| Label | Meaning | What to do |
| ----- | ------- | ---------- |
| `factory: done` | The run finished and a draft pull request was opened | Review it |
| `factory: needs info` | Only when triage says the ticket is not ready | Edit the issue |
| `factory: failed` | Checks failed, the factory crashed, or it refused something | Read the comment, fix the ticket if the cause is there, then comment `/factory` |

The owner can create them once with `gh label create "factory: done" --color 0e8a16`, `gh label create "factory: needs info" --color fbca04` and `gh label create "factory: failed" --color d93f0b`; the workflow also creates any that are missing.

Ways to run again (a run for the same issue waits if one is already going). Besides the ways below, there is one **automatic retry** (our own addition, not part of the Open Factory Spec): whenever `main` changes, each open issue labelled `factory: failed` gets another try on the new code, because the fix for a failure may be the change that just landed. Issues labelled `factory: needs info` are left alone (they wait for you to add detail), and so is the issue whose own draft pull request was just merged. The workflow comments "automatic retry 1 of 2" on the issue before it starts. **The cap is 2 automatic retries per issue, ever**, counted by those comments (so you can see the count on the issue); after that only a person starts a run. The cap keeps a ticket that can never work from looping and tying up your computer. The rules live in `factory-runtime/extensions/auto-retry.ts` and the trigger in `.github/workflows/factory-retry.yml`.

- **Edit the issue** while it has `factory` and `factory: needs info`.
- **Comment `/factory`** (nothing else in the comment) on the issue. Only the owner, members and collaborators count. The factory reacts with 👀 so you know it saw it.
- **Add the `factory` label** to an issue.
- **Run workflow:** Actions tab, *Factory*, *Run workflow*, type the issue number.

Model requests use **temperature 0** (no randomness when the model picks its next word), so the same issue on the same model gives the same result each time. Running again without changing the ticket will therefore usually fail the same way: improve the ticket first.

If Ollama stops mid-run the run fails and the label is `factory: failed`; start Ollama again and comment `/factory`.

If the branch `factory/issue-N` already exists from an earlier run, delete it on GitHub first.

### Token budgets, limits and the table in the comment

A **token** is a small piece of text (roughly three quarters of a word) that a model reads or writes. Hosted models are priced and limited by tokens; Ollama on your computer has no price or daily limit, but tokens still measure how much work a stage did. An agent re-reads the whole conversation on every turn, so a long run can read millions of input tokens.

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

Each stage in `factory/factory.yaml` has limits (our own `x-` extension fields: the Open Factory Spec ignores keys that start with `x-`, and the code for each is a file in `factory-runtime/extensions/`):

| Field | Meaning | triage | write-tests | implement | handoff |
| --- | --- | --- | --- | --- | --- |
| `x-max-turns` | Most turns (a turn is one model reply, possibly with tool calls) the agent may take | 8 | 20 | 30 | 3 |
| `x-token-budget` | Most input tokens the stage may use, over all its attempts | 60,000 | 160,000 | 240,000 | none |
| `x-timeout-minutes` | Time before the agent is stopped | 10 | 30 | 60 | 10 |

Triage and handoff are also `x-read-only`: they may read files but not write any. Implement is the largest because it reads the most code and gets a second attempt. After each stage the `token-budget` check compares the stage's input tokens with its budget. Over the budget the check fails, the stage is **not** tried again (another try would spend even more), and the run ends as `factory: failed`. A budget is a guard rail, not a goal: raise it in `factory/factory.yaml` if good runs keep hitting it. The numbers in `factory/factory.yaml` are the truth; these were current when this was written.

**Reading less.** The agent loop's file listing skips `node_modules` and `.git`, and it only reads the files its tools ask for.

**Which model.** Every stage (triage, write the tests, implement, hand off) uses Ollama's `qwen2.5-coder:14b`, run on your own computer by the factory's own agent loop (see "The factory's own agent loop and its model (Ollama)" below). There is no key, no price and no daily quota. The limits that remain are your computer's memory and speed and each stage's time limit.

**When a run stops.** If Ollama is not running or the model is not pulled, the first step of the run fails with the command to fix it. A stage that runs out of time or over its token budget stops and the issue gets a short message with the label `factory: failed`.

### Why the checks are started by hand on the factory's branch

GitHub does not start other workflows for a pull request opened with the built-in `GITHUB_TOKEN` (a safety rule against endless loops). So the Factory workflow starts the CI workflow on the new branch itself (`gh workflow run ci.yml --ref factory/issue-N`; CI has a `workflow_dispatch` trigger for this). The results appear on the pull request, because they belong to the same commit. Because a model wrote that branch, two safeguards apply: before any pull request is opened the runtime checks every file the whole run changed (only `src/` and new files under `test/` are allowed, never workflow files or configs). CI on pull requests runs on Ubuntu only; the browser screenshot jobs are off for now (the full checks, `ci-full.yml`, are started by hand).

## The factory's own agent loop and its model (Ollama)

**Why Ollama.** Every model call goes to **Ollama** (a program that runs AI models on your own computer) and its model **qwen2.5-coder:14b** (a model made for writing code; "14b" means 14 billion parameters, the numbers a model learns). It is the only model provider the factory has: it is free, has no daily request limit and needs no key. The cost is speed and skill: a local model is slower and makes more mistakes than a big hosted one, which is why each stage has a generous time limit and the checks decide whether its work is good. It needs about 12 GB of memory while running.

**One-time setup on the computer that runs the factory:**

1. Install Ollama from <https://ollama.com> and start it (the app, or `ollama serve`).
2. Download the model: `ollama pull qwen2.5-coder:14b` (about 9 GB; it needs about 12 GB of memory while running, so 16 GB of RAM is a comfortable minimum).

Before the first stage the runtime asks Ollama for its models (`GET /api/tags`). If Ollama is not running it stops with "Ollama is not reachable ... Start Ollama"; if the model is missing it stops with "Run: ollama pull qwen2.5-coder:14b". If Ollama runs on another computer, set `OLLAMA_HOST` (default `http://localhost:11434`).

**How the loop works.** The file [`factory-runtime/agent.ts`](../factory-runtime/agent.ts) uses only the built-in `fetch`, and `harness.ts` starts it for each stage with its time limit. Here is the path of one stage:

```
GitHub issue
  -> stage prompt (the worker's rules + the stage's task + the ticket + earlier results)
  -> Ollama   POST /api/chat   (messages + the list of tools)
  -> the model answers with a tool call, for example read_file {"path": "src/server.ts"}
  -> the loop runs the tool inside the repository folder
  -> the result is added to the conversation and sent to Ollama again
  -> ... until the model answers without a tool call (the stage is done) or x-max-turns is reached
  -> the runtime runs the stage's checks, commits, and goes to the next stage
  -> after handoff (which runs only if everything passed): draft pull request
```

The model has five tools: `list_files(dir)`, `read_file(path)`, `edit_file(path, old_text, new_text)`, `write_file(path, content)` and `run_tests()` (runs the stage's test command: the acceptance test while writing tests, `npm run verify` while implementing; the factory first runs `npm run format` so layout alone never fails; returns the last 60 lines). `edit_file` replaces one exact piece of an existing file (`old_text`) with new text (`new_text`); `write_file` is for new files. Why: a small model often breaks the syntax (the grammar rules of the code) when it must retype a whole file, but copying a few lines is far more reliable. If `old_text` is not found exactly, the tool retries line by line while ignoring spaces at the start and end of each line, and if that finds exactly one place it replaces it (re-indenting `new_text` to the file when it has less indentation). An empty `old_text` adds `new_text` at the end of the file. If it is still not found, or appears more than once, nothing changes and the model gets a short message saying what to fix. After each change to a `.ts` file the factory checks that the file still parses (the syntax gate); if not, the change is taken back and the model gets the error with the lines around it. Every path is checked: anything outside the repository folder (`..`) or inside `.git` is refused and the model is told so. Some models write a tool call as JSON text instead of the proper field, sometimes in a code fence and sometimes after a sentence saying what they are about to do; the loop accepts that too when it is a valid call to one of the five tools (the first such call in the text runs). Text with no valid call is the final answer.

**Tokens and limits.** Ollama reports `prompt_eval_count` (input tokens) and `eval_count` (output tokens) for each turn; the loop adds them up for the token table and for `x-token-budget`. `num_ctx` (the context window: how many tokens the model can hold at once) is set to 16384, because Ollama's own default is only 2,048 to 4,096 and silently drops the start of the conversation, which is where the instructions are. Every request uses `temperature: 0`, so the same issue gives the same result each run. Stage limits are in `factory/factory.yaml` with the reasoning for each number.

**Where to look when a run fails.** Every turn is written to a log in the run folder (and the end of it is shown in the issue comment): the tokens, each tool call with its arguments shortened, and the size of each result. The event log `events.jsonl` in `.factory/runs/issue-N/` records the stages, checks and results (never keys or prompts).

**Spec files and our additions.** The folder `factory/` holds only what the Open Factory Spec asks for: `factory.yaml`, `stages/` and `workers/`. Everything we added beyond the spec is a small file in `factory-runtime/extensions/` and an `x-` key in `factory.yaml`: `token-budget`, `files-changed`, `acceptance-test`, `protected-paths`, `compile-gate`, `repeated-call-nudge` and `read-before-edit` (the model may not edit a file it has not read: it is handed the file's content instead, and its next edit goes through). The README, section 11, explains each and why we added it.

## Writing a ticket

A ticket is an ordinary GitHub issue in plain words. There is no form and no required headings. You write **no code and no test**: the factory's own write-tests stage writes the test. Triage says "ready" when it can tell from your issue (a) what the app should do differently, (b) how someone would see or use the change, and (c) how to tell it works. The change must be to the app itself and small enough for one pull request.

Only the repository owner, members and collaborators can start a run; a stranger's issue starts nothing, because the factory runs code on your computer.

**A worked example.** Title: `Add a health check address`. Body:

```
The bakery assistant should have a small web address, /health, that says the app is
running, so a monitoring tool can check it. Opening /health in a browser should show
the word "ok". It should not need any question or key.
```

That says what changes, how you see it and how you know it works. Compare with `make it better`, which triage hands back as **needs info**.

Tips: ask for one small thing; give a real example of what you expect to see; say what must not change. Small tickets succeed far more often, because a local model has limited time and memory. [`docs/backlog.md`](backlog.md) lists ready ideas.

## Reading a run

- **The issue comment** (above) is the summary: the Result line, the Path line, the stage table, the checks and the changed files.
- **The Actions tab** shows each step of the run. Open the *Factory* run, then the artifact `factory-issue-N` for the event log.
- **The pull request** (when done) lists the changed files and how the acceptance test proves the change. Merging it closes the issue.
- **On your computer**, `.factory/worktrees/issue-N` is the branch's working folder and `.factory/runs/issue-N` holds the comment, the event log and the agent logs. Both are ignored by git, and you can delete them when you are finished.

## Troubleshooting

| What you see | What it means | What to do |
| --- | --- | --- |
| The first step fails: "Ollama is not reachable" | Ollama is not running | Start Ollama (the app, or `ollama serve`), then comment `/factory` |
| The first step fails: "Run: ollama pull qwen2.5-coder:14b" | The model is not downloaded | Run that command, then comment `/factory` |
| Nothing starts when you open an issue | The runner is off, or the author is not the owner, a member or a collaborator | Start the runner (`run.cmd` or `./run.sh`); check *Settings → Actions → Runners* shows **Idle** |
| `factory: needs info` | Triage listed what the ticket is missing | Answer those points in the issue (editing it starts a new run) |
| `factory: failed`, a stage "timed out" | The model was too slow for the stage's time limit | Make the ticket smaller; raise `x-timeout-minutes` in `factory/factory.yaml` if good runs keep hitting it |
| `factory: failed`, "used N input tokens, budget M" | The model looped or read too much | Make the ticket smaller, or raise `x-token-budget` |
| `factory: failed`, a check failed | The comment names the check and the end of its output; the stage's token counts and checks stay in the comment, and the factory threw away that stage's files ("Thrown away (<stage> failed): <files>") | Read the output. If the ticket was unclear, improve it and comment `/factory` (same ticket, same result: temperature is 0) |
| "branch `factory/issue-N` already exists" | An earlier run left its branch on GitHub | Delete the branch on GitHub, then comment `/factory` |
| `gh` is not installed or not signed in | The runner computer needs the GitHub command line | Install it from <https://cli.github.com> and run `gh auth login` |

If something else goes wrong, open the Factory run in the Actions tab and read the failing step; the message says what to fix.

## Glossary

- **Runner:** the small GitHub program on your computer that takes jobs from GitHub.
- **Ollama:** the program that runs the model on your computer.
- **Stage:** one step of a run: triage (which also writes the spec), write-tests, implement, handoff.
- **Spec:** the plain plan the triage stage writes for a ready ticket: for each behavior the input, the expected result and where in the code to change it. The factory reads the code to help (the "facts") and passes the spec to write-tests and implement.
- **Check:** an automatic test of a stage's work. A failed check gives the model one more try; when any stage fails, its files are thrown away.
- **Acceptance test:** the test the factory writes first. It fails today and must pass when the feature is built. It is locked: no later stage may change it.
- **Token:** a small piece of text (about three quarters of a word) that a model reads or writes.
- **Temperature:** how much randomness the model uses. The factory uses 0.
- **Open Factory Spec:** the open, portable format (YAML and Markdown files) that describes the factory; see the README, section 11.

For the design behind all this read [`design/factory.md`](design/factory.md) and [`design/open-factory.md`](design/open-factory.md).
