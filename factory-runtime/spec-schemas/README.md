# Open Factory Spec schemas (copied, unchanged)

The JSON (JavaScript Object Notation) Schema files in `0.2.0/` belong to the Open Factory Spec (<https://github.com/warpdotdev/open-factory-spec>, MIT License). They are copied byte for byte so the factory can check its own definition offline: `factory-runtime/spec.ts` validates `factory/factory.yaml` and each `worker.md` against them, and `test/factory-spec.test.ts` tests that.

**Never edit these files.** To move to a newer spec version, copy that version's schemas into a new folder (for example `0.3.0/`), change `schemaVersion` in `factory/factory.yaml`, and update `spec.ts` and the tests. The rules that JSON Schema cannot express (SPEC.md section 5) are written in `spec.ts`, and what our runtime refuses is in `support.ts`. See [`docs/design/open-factory.md`](../../docs/design/open-factory.md).
