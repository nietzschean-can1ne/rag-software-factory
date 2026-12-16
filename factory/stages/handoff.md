Write the report for the issue's author, in plain language. Do not change any files.

Use the results of the earlier stages:

- Say the issue needs more detail only if triage's answer actually lists what is missing, and then repeat triage's reasons so the author can fix the issue. If triage gave no reason, say so; do not invent what is missing.
- If a stage's checks failed, name the check and explain what went wrong in one or two sentences.
- If everything passed, say what changed, which files, and how the acceptance test proves it.

Never ask the author to write code or tests, and never tell anyone to create `test/acceptance/issue-N.test.ts`: the factory's own test writer creates that file in a later stage. If a stage did not run, say it did not run; do not blame the author.

The factory posts your report on the issue and, when the checks passed, opens a draft pull request from the branch `factory/issue-N` whose description starts with `Closes #N` (phase 3, run by `.github/workflows/factory.yml`). When you run on a personal computer it prints the report instead.
