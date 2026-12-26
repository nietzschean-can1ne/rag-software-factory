# The software factory: a student guide

You write an ordinary GitHub issue. GitHub hands the job to a small program (the **runner**) that you keep on your own computer. The runner starts the factory, the factory asks an AI (artificial intelligence) model to write the change — **Claude Code** on your Claude subscription by default (no API (application programming interface) key needed), or free offline **Ollama** on your own computer, or a hosted model (`gemini`, `openai`, `grok`) — and a **draft pull request** (a proposed change that is not ready to merge until you say so) comes back.

```
you open an issue -> GitHub -> runner on your computer -> factory + Claude Code (or Ollama / hosted model) -> draft pull request
```

The runner is like a game client talking to a game server: it holds a connection open to GitHub, and when a job is waiting GitHub sends it down that connection. GitHub never connects into your computer, and the computer must be on, with the runner running, for a job to start.

How the factory works inside, and why: [`design/factory.md`](design/factory.md).

## 1. What to expect (read this first)

In Ollama mode (`FACTORY_AGENT=ollama`), the factory uses a small local model, `qwen2.5-coder:14b` (14 billion parameters), so it is slower and makes more mistakes than the default Claude Code mode (`claude-opus-5-5`) or another big hosted model. Measured on real Ollama runs:

- A **small, one-place change written in plain words passes.** Issue 50 ("Health check route", a new `/api/health` route) was built, checked and opened as pull request 53 without help. Its ticket named the one function to change and gave the exact answers, but no code.
- A **change that touches several files passed only after the ticket gained a code-like "Where to change it" section** that named the files and functions. Issue 22 ("Clickable sources", changing the server, the chat page and the sources list) ended as pull request 59 only that way; the plain-language version failed. This goes against the plan that tickets contain no code, and it is the factory's main known weakness.
- The weaknesses of the model are known (they are listed in [`design/factory.md`](design/factory.md) section 9): it breaks syntax when it retypes more than a few lines, answers with code instead of saving a file, repeats or undoes its own edits, invents packages, and writes tests that do not compile. The factory has a guard for each (the "extensions"), and they help, but they do not make a hard ticket easy.

So: **ask for one small thing**, give a real example of what you will see, and expect to try again and to read the pull request carefully. In Ollama mode, two reruns of the same unchanged ticket usually end the same way (temperature 0, no randomness), so improve the ticket before running again.

## 2. Set up your factory (once)

1. **Get your own copy of the repository.** Clone (download) the project, create a new empty repository on your own GitHub account (private is recommended), and push to it:

   ```
   git clone https://github.com/<owner>/<project>.git moonbeam
   cd moonbeam
   git remote set-url origin https://github.com/<you>/<your-repo>.git
   git push -u origin main
   ```

   You create issues in **your** repository, not in the original. `factory/factory.yaml` names a repository under `repositories:`; change it to yours.
2. **Pick the model.** The default is **Claude Code**: install it from <https://claude.com/claude-code>, run `claude` once and sign in with your Claude subscription (never set `ANTHROPIC_API_KEY` on this computer: a key is billed per token, and the factory refuses to start with one). To use another model instead, set the repository variable `FACTORY_AGENT` to `ollama` (and do the next step), or `gemini`, `openai` or `grok`. On your own computer the first `npm run open-factory` asks once and saves the answer to `.env`.
3. **Only for `FACTORY_AGENT=ollama`: install Ollama** (the program that runs AI models on your own computer) from <https://ollama.com>, start it, and download the model (about 9 GB (gigabytes); it needs about 12 GB of memory while running, so 16 GB of RAM (random access memory) is a comfortable minimum):

   ```
   ollama pull qwen2.5-coder:14b
   ```

   Ollama listens at `http://localhost:11434`. The first step of every Ollama run checks that it answers and that the model is there, and says what to fix if not.
4. **Install the tools the runner needs:** Node.js 26 (`node --version`), Git (on Windows, Git for Windows, which also provides `bash`) and the GitHub command line, `gh` (<https://cli.github.com>), signed in with `gh auth login`.
5. **Add a self-hosted runner** (a runner that you host yourself). In your repository on GitHub open **Settings, Actions, Runners, New self-hosted runner**, choose your operating system and run the commands GitHub shows, one by one, in a new folder **outside** the project. Accept the defaults when `config` asks. Then start it: `run.cmd` on Windows, `./run.sh` on macOS or Linux. It prints "Listening for Jobs" and shows as **Idle** under Settings, Actions, Runners. To keep it running without a window, install it as a service (Windows: `svc.cmd install` then `svc.cmd start`; macOS and Linux: `sudo ./svc.sh install` then `sudo ./svc.sh start`).
6. **Allow the pull request.** In **Settings, Actions, General, Workflow permissions** choose **Read and write permissions** and tick **Allow GitHub Actions to create and approve pull requests**.
7. **Create the `factory` label** (a coloured tag on an issue): `gh label create factory --description "Build this issue with the software factory" --color 5319e7`. The workflow creates the three status labels itself.

**Keep your runner safe.** A self-hosted runner runs the repository's workflow files on your own computer, so anyone who can make it run something can run commands as you.

- Use a **private** repository and do not add collaborators you do not trust. (In a public one, require approval for fork pull request workflows under Settings, Actions, General.)
- The factory workflow starts only for trusted people: the owner, organization members and collaborators. A stranger's issue, comment or label starts nothing. `ci.yml` always runs on GitHub's own computers, never on your runner.
- Only add a runner to a repository you own, and remove it (Settings, Actions, Runners) when you stop.

### Keys for `FACTORY_AGENT=gemini`, `openai` or `grok` (optional)

The five choices are `claude` (the default), `ollama`, `gemini`, `openai` and `grok` (step 2 above). The last three run the factory's own loop against a hosted model. Each one uses an **OpenAI-compatible endpoint** (a web address that accepts the same chat requests as OpenAI's service), so setup is only a key:

| Provider | Environment variable | Default model |
| --- | --- | --- |
| Gemini | `GEMINI_API_KEY=...` | `gemini-4-hydrogen` |
| OpenAI | `OPENAI_API_KEY=...` | `gpt-6.2-sol` |
| Grok (xAI) | `XAI_API_KEY=...` | `grok-4.7` |

For local runs (`npm run open-factory`), put the key and optional `FACTORY_MODEL=<model name>` in `.env`. For GitHub Actions runs triggered by `/factory`, `.env` is ignored by git and absent from the runner's fresh checkout, so set those variables in the **self-hosted runner computer's environment** and restart the runner. The table of addresses, key names and defaults is `factory-runtime/providers.ts`. Keys are read only from the environment; the factory never prints them or passes them to the checks. Gemini's free tier has tight rate limits; when it says "too many requests" (HTTP (HyperText Transfer Protocol) 429), the loop waits briefly and retries twice, then fails the stage (see Troubleshooting). The README has costs and where to get each key.

## 3. Writing a ticket

A ticket is an ordinary GitHub issue in plain words. There is no form and no required headings. You write **no test**: the factory's own `write-tests` stage writes it. The stage called triage says **ready** when it can tell from your issue (a) what the app should do differently, (b) how someone would see or use the change, and (c) how to tell it works. The change must be to the app itself (not to the factory, the workflows or `bakery-docs/`) and small enough for one pull request. Only the owner, members and collaborators can write tickets the factory accepts.

**Example that passes** (issue 50, shortened): a first sentence ("Add a health check route so a script or a person can see that the server is up without asking a question"), then the exact behaviour (`GET /api/health` answers 200 with `{"status":"ok"}`; another method answers 405 with `{"error":"Use GET."}`; it must not call the model), the one place to change ("in `createAppServer` in `src/server.ts`, next to the `/api/ask` route") and a two-line example of requests and answers. No code, no test. Compare with `make it better`, which triage hands back as **needs info**.

**Normally you never name files or functions.** Before triage answers, the factory reads the code itself (the source files, their functions, and which existing tests pin exact output). Triage then either asks you **plain questions** (label `factory: needs info`; answer them in the issue and the factory runs again) or writes a **spec**: for each behaviour the input, the expected result and where in the code to change. After the model writes the spec, the factory checks it with code (the check `spec-aim`): each "Where to change it" line must name a file and a function, must not point at a function an existing test pins, and must cover every place the ticket names (the chat page, a route, the database lookup). If not, triage gets one repair turn with the exact problem; if the spec is still wrong the run goes on and the comment says so. The comment on your issue shows the facts the code found (only for the files the spec stage was given and the files the run changed; each function the app's own tests pin is listed once with all its tests), then the spec (with any repeated "Do not change" section removed), marked as written by the model and not checked. If the test writer later asserts an exact message or status code that is in neither your issue nor the spec, the `acceptance-test-matches-spec` check fails it and gives the line to write instead (for example `toBeDefined()`, or the strings the ticket does state), so if you care about an exact message or status code, say it in the issue. With a small local model, plain issue 50 passes end to end, while plain issue 22 now gets past `write-tests` but still fails at `implement`, so in Ollama mode keep the "Where to change it" section for a change across several files.

**Workaround in Ollama mode when a multi-file change fails:** add a "Where to change it" section that tells the small local model where to look, file by file and function by function. The one that made issue 22 pass was very specific: it named `handleAsk` in `src/server.ts` and what to add to it, a new `getChunk` function in `src/store.ts` with the query to use, the new route, and the function in `public/index.html` to change, and it warned which existing test must not change. That is close to pseudo-code; it is the price of a small local model today.

Tips: one small thing; a real example of what you expect to see; say what must not change. [`backlog.md`](backlog.md) lists open ideas.

## 4. Starting a run and watching it

Opening an issue is enough when you are the owner, a member or a collaborator. Other ways to start (a run for an issue waits if one is already going for it):

- add the `factory` label to an issue;
- edit an issue that has `factory` and `factory: needs info` (fixing the ticket starts a new run);
- comment exactly `/factory` (nothing else) on an issue labelled `factory`; the factory reacts with eyes so you know it saw it;
- **Actions** tab, *Factory*, *Run workflow*, and type the issue number;
- **automatic retry** (below).

Then look at your runner window (it prints `Running job`) and the **Actions** tab: open the *Factory* run to see each step (check Claude Code by default — or check Ollama when `FACTORY_AGENT=ollama` — install, run the factory, push, comment). In default Claude mode, the first step fails with a plain message if Claude Code is missing or signed out, or if `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` is set; in Ollama mode, it fails if Ollama is not running or the model is not pulled. A run can take from a few minutes to an hour; each stage has a time limit.

### Automatic retry

Whenever `main` changes, every open issue labelled `factory` and `factory: failed` gets another try on the new code, because the change that just landed may be the fix. Issues labelled `factory: needs info` are left alone, and so is the issue whose own pull request was just merged. The workflow first comments "automatic retry 1 of 2". **The cap is 2 automatic retries per issue, ever**, counted by those comments, so a ticket that can never work cannot tie up your computer. You can still comment `/factory` as often as you like. (Workflow `factory-retry.yml`, rules in `factory-runtime/extensions/auto-retry.ts`.)

## 5. Reading the result

The comment on the issue is built by the factory's own code from facts it measured, not written by the model. In order, it has: a **Result** line, a **Path** line (the stages that ran), in Claude mode a **Mode** line, a table of stages (time, input and output tokens, plus **Turns** and **API price** columns and an **API price total** line in Claude mode), **Checks**, **Changed files**, any **Thrown away** files (a stage's edits are thrown away when its checks still fail after the second try), **Facts the factory found in the code** (collapsible, plus which files were given to the spec stage in full), **Spec written by the model (not checked)** (with a note if `spec-aim` still found problems after one repair), **Summary written by the model (not checked)**, and on stage errors a collapsed **Last lines of the agent output** block. The run's event log is attached to the run as the artifact `factory-issue-N`.

After every run the issue has exactly one status label:

| Label | Meaning | What to do |
| --- | --- | --- |
| `factory: done` | The run finished and a draft pull request ("Closes #N") was opened on the branch `factory/issue-N`. Its checks start by themselves (Ubuntu, Windows and macOS, plus browser screenshots using the pretend Gemini) | Read the changes and the test; mark it ready and merge it yourself if you agree |
| `factory: needs info` | Triage said the ticket is not ready and lists what is missing | Edit the issue; the factory runs again |
| `factory: failed` | A check failed, the stage ran out of time or tokens, the factory crashed, or it refused something. No pull request is opened | Read the comment; improve the ticket if the cause is there, then comment `/factory` |

**Tokens.** A token is a small piece of text (about three quarters of a word) that a model reads or writes. Ollama has no price or daily limit, but tokens measure how much work a stage did, and each turn re-reads the whole conversation, so input grows fastest. In Claude mode the tokens come from Claude Code's JSON (JavaScript Object Notation) output and count cached input tokens too, and the comment adds the price Claude Code reports, "what this would cost on the API; not billed on a subscription". "unknown" means the number was not reported; the factory never guesses.

**Limits per stage** (`x-max-turns`, `x-claude-token-budget` and `x-token-budget` in input tokens, `x-timeout-minutes` in `factory/factory.yaml`; the file is the truth):

| | triage | write-tests | implement | handoff |
| --- | --- | --- | --- | --- |
| Most turns | 8 | 20 | 30 | 3 |
| Input token budget (Claude mode, `x-claude-token-budget`) | 600,000 | 1,500,000 | 3,000,000 | none |
| Input token budget (Ollama / hosted loop, `x-token-budget`) | 60,000 | 160,000 | 240,000 | none |
| Minutes | 10 | 30 | 60 | 10 |

Going over the token budget ends the stage without another try (another try would spend more). Raise a limit only if good runs keep hitting it.

**On your computer**, `.factory/worktrees/issue-N` is the branch's working folder and `.factory/runs/issue-N` holds `comment.md`, `events.jsonl`, `result.json`, `pull-request.md` (when finished) and the agent logs (every turn of the model, with keys blanked out). Both are ignored by git; delete them when you are finished.

## 6. Running on your own computer without GitHub

Humans only: `npm run open-factory -- <issue number> --unsandboxed` runs the same runtime directly (needs Claude Code signed in by default, Ollama running when `FACTORY_AGENT=ollama`, or the provider API key in `.env` when `FACTORY_AGENT` is `gemini`, `openai` or `grok`, plus `gh` signed in). The flag is needed because agents there are not in a sandbox; inside GitHub Actions the job's virtual machine is the sandbox, so it is not needed. Never run this from tests or CI (continuous integration).

## 7. Troubleshooting

| What you see | What it means | What to do |
| --- | --- | --- |
| First step fails: "Claude Code is not installed / not signed in on this PC: run claude and sign in" | The runner computer has no Claude Code, or it is signed out | Run `claude` on that computer, sign in, then comment `/factory` |
| First step fails: "API key on the runner" | `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` is set on the runner, which would bill per token | Remove the variable from the runner's environment, restart the runner, then comment `/factory` |
| `factory: failed` with a usage-limit message from Claude Code | Your subscription's usage window is used up | Wait for it to reset, then comment `/factory`, or switch `FACTORY_AGENT` |
| First step fails: "Ollama is not reachable" | Ollama is not running | Start Ollama (the app, or `ollama serve`), then comment `/factory` |
| First step fails: "Run: ollama pull qwen2.5-coder:14b" | The model is not downloaded | Run that command, then comment `/factory` |
| Nothing starts | The runner is off, or the author is not the owner, a member or a collaborator | Start the runner; check Settings, Actions, Runners shows **Idle** |
| `factory: needs info` | Triage listed what is missing | Answer those points by editing the issue |
| `factory: failed`, "timed out" | The model was too slow for the time limit | Make the ticket smaller |
| `factory: failed`, "used N input tokens, budget M" | The model looped or read too much | Make the ticket smaller |
| `factory: failed`, "the model did not save any file" | The model wrote code in its answer instead of saving it | Make the ticket smaller or add a "Where to change it" pointer |
| `factory: failed`, a check failed | The comment names the check and the end of its output | Read it; improve the ticket and comment `/factory` |
| The push is rejected because `factory/issue-N` exists | An earlier run left that branch on GitHub | Delete the branch on GitHub, then comment `/factory` |
| `gh` is not installed or not signed in | The runner computer needs the GitHub command line | Install it and run `gh auth login` |
| `factory: failed`, "Set GEMINI_API_KEY in .env to use Gemini" (or OPENAI_API_KEY, XAI_API_KEY) | The key for the chosen provider is not set | For local `npm run open-factory`, add it to `.env`; for GitHub Actions (`/factory`), set it in the self-hosted runner computer's environment and restart the runner, then comment `/factory` |
| `factory: failed`, "Gemini answered HTTP 429 after 3 tries" (or 503) | The provider's rate limit (too many requests) or an outage (service unavailable) | Wait a few minutes, or switch to a paid key, then comment `/factory` |
| Ollama stops mid-run | The run fails | Start Ollama, then comment `/factory` |

If something else goes wrong, open the Factory run in the Actions tab and read the failing step.

## 8. Glossary

- **Acceptance test:** the test the factory writes first. It fails today, must pass when the feature is built, and is locked afterwards.
- **Check:** an automatic test of a stage's work, run by code the model cannot skip. A failed check gives the model one more try; if it fails again, the stage's files are thrown away.
- **Claude Code:** the Claude command-line program. The factory runs each stage with it by default, signed in with your subscription (no API key, so no per-token bill).
- **FACTORY_AGENT:** the setting that picks the model: `claude` (default), `ollama`, `gemini`, `openai` or `grok`.
- **Ollama:** the program that runs the model on your computer.
- **Open Factory Spec:** the open file format that describes the factory; see [`design/open-factory.md`](design/open-factory.md).
- **OpenAI-compatible endpoint:** a web address that accepts the same chat requests as OpenAI's service. Gemini, OpenAI and Grok each have one.
- **Runner:** the small GitHub program on your computer that takes jobs from GitHub.
- **Spec:** the plain plan triage writes for a ready ticket; write-tests and implement both receive it.
- **Stage:** one step of a run: triage (which also writes the spec), write-tests, implement, handoff.
- **Temperature:** how much randomness a model uses. In Ollama mode the factory uses 0.
