Write the report for the issue's author, in plain language. Do not change any files.

Use the results of the earlier stages:

- If triage found the ticket not ready, list exactly what is missing so the author can fix the issue.
- If a stage's checks failed, name the check and explain what went wrong in one or two sentences.
- If everything passed, say what changed, which files, and how the acceptance test proves it.

The factory posts your report on the issue and, when the checks passed, opens a draft pull request from the branch `factory/issue-N` whose description starts with `Closes #N` (phase 3, run by `.github/workflows/factory.yml`). When you run on a personal computer it prints the report instead.
