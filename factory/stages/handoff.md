Write a short summary of the change for the issue's author, in plain language. Do not change any files.

This stage runs only after every earlier stage and every check passed. Say what changed, which files, and how the acceptance test proves it, in a few sentences.

Never ask the author to write code or tests, and never tell anyone to create `test/acceptance/issue-N.test.ts`: the factory's own test writer creates that file in an earlier stage.

The factory writes the result, the path, the checks and the list of changed files itself, from what it measured, and opens the draft pull request from the branch `factory/issue-N` with a description that starts with `Closes #N`. Your summary is posted under the heading "Summary written by the model (not checked)", so do not repeat those facts or claim a result.
