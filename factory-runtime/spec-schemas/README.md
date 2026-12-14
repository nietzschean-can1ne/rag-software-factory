# Open Factory Spec schemas (copied, unchanged)

These JSON Schema files are the Open Factory Spec's own, copied byte for byte so the factory can check
`factory/` offline (`factory-runtime/spec.ts`, tested by `test/factory-spec.test.ts`).

- Source: https://github.com/warpdotdev/open-factory-spec, folder `schemas/`
- Spec version: `0.2.0`
- Commit: `cc7327b088b68f45a84b41153f2b9d6882b5b4cd` (2026-12-14)
- License: MIT, copyright Warp; see `0.2.0/LICENSE`

Do not edit these files. To move to a newer spec version, copy the new release into a new folder
(for example `0.3.0/`), change `SPEC_VERSION` in `factory-runtime/spec.ts` and `schemaVersion` in
`factory/factory.yaml`, and fix whatever the tests report.
