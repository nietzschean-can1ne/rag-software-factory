Write the acceptance test for this ticket, following your worker rules.

The file is `test/acceptance/issue-N.test.ts`, a Vitest test (`import { describe, expect, it } from "vitest"`). Import only files that exist in the repository; use `list_files` and `read_file` to look first.

The feature is NOT built yet, so the test is supposed to FAIL. Do not try to make it pass.

1. Write the test file with `write_file`.
2. Run `run_tests` once. It should fail because the feature is missing (a failed `expect`, or a missing export of the feature). If it fails for a mistake in your test (syntax error, wrong import of a file that does exist), fix the file once and run once more.
3. Then stop: answer with one short sentence saying what the test checks. Do not call any more tools.
