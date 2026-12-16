import { checkDiff, listChanges } from "../../factory/guard.ts";

/**
 * Our own addition to the Open Factory Spec, not part of it: the `protected-paths` check. Only
 * `src/**` and new files under `test/` may change (the rules live in factory/guard.ts).
 */
export async function protectedPaths(ctx: {
  cwd: string;
}): Promise<{ ok: boolean; output: string }> {
  const problems = checkDiff(await listChanges(ctx.cwd));
  return { ok: problems.length === 0, output: problems.join("\n") };
}
