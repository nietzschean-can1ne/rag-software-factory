import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runChecks } from "../factory-runtime/checks.ts";
import { NO_FILE_SAVED } from "../factory-runtime/extensions/files-changed.ts";
import { makeTempRepo } from "./helpers/tempRepo.ts";

const quiet = { emit: () => {}, file: "" };
const check = (cwd: string) =>
  runChecks(["files-changed"], { cwd, issueNumber: 1 } as never, quiet as never);

describe("the files-changed check", () => {
  it("fails with the plain reason when no file changed", async () => {
    const [result] = await check(makeTempRepo({ "src/a.ts": "export const a = 1;\n" }));
    expect(result?.ok).toBe(false);
    expect(result?.output).toBe(NO_FILE_SAVED);
    expect(NO_FILE_SAVED).toBe("the model did not save any file (no write_file call)");
  });

  it("passes after a file is changed or created", async () => {
    const repo = makeTempRepo({ "src/a.ts": "export const a = 1;\n" });
    writeFileSync(join(repo, "src/a.ts"), "export const a = 2;\n");
    expect((await check(repo))[0]?.ok).toBe(true);
    const other = makeTempRepo({ "src/a.ts": "export const a = 1;\n" });
    writeFileSync(join(other, "src/new.ts"), "export const b = 1;\n");
    expect((await check(other))[0]?.ok).toBe(true);
  });
});
