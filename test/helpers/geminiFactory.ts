import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const FACTORY_ROOT = new URL("../../factory/", import.meta.url).pathname.replace(
  /^\/([A-Za-z]:)/,
  "$1",
);

/**
 * A copy of the real factory/ folder switched back to Gemini (the way a student would switch, see the
 * comment in factory.yaml), with a backup model on every stage. For tests of the Gemini harness path and
 * the model-unavailable fallback, which the Ollama default does not use.
 */
export function geminiFactoryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "factory-gemini-"));
  const copy = join(root, "factory");
  cpSync(FACTORY_ROOT, copy, { recursive: true });
  const file = join(copy, "factory.yaml");
  const yaml = readFileSync(file, "utf8")
    .replace(
      / {2}harness:\r?\n {4}type: ollama\r?\n {4}model: qwen2\.5-coder:14b\r?\n/,
      "  harness:\n    type: gemini\n    model: gemini-3.8-flash\n    auth: { source: secret, secretName: GEMINI_API_KEY }\n",
    )
    .replace(/( {6}x-max-turns: \d+\r?\n)/g, "$1      x-fallback-model: gemini-3.6-flash\n");
  writeFileSync(file, yaml);
  return copy;
}
