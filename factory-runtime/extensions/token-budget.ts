import type { CheckContext } from "../checks.ts";
import { formatTokens } from "../usage.ts";

/**
 * Our own addition to the Open Factory Spec, not part of it: a limit on the input tokens a stage may
 * use (`x-token-budget` in factory.yaml), judged by the `token-budget` check after the stage.
 */

/**
 * The stage stayed inside its input-token budget. Unknown usage cannot be judged, so it passes
 * and says so.
 */
export async function tokenBudget(ctx: CheckContext): Promise<{ ok: boolean; output: string }> {
  if (ctx.tokenBudget === undefined)
    return { ok: true, output: "No token budget is set for this stage." };
  if (!ctx.tokenUsage) {
    return {
      ok: true,
      output: "Token usage is unknown for this agent program, so the budget was not checked.",
    };
  }
  const used = ctx.tokenUsage.input;
  if (used > ctx.tokenBudget) {
    return {
      ok: false,
      output: `${ctx.stage ?? "The stage"} used ${formatTokens(used)} input tokens, budget ${formatTokens(ctx.tokenBudget)}.`,
    };
  }
  return {
    ok: true,
    output: `Used ${formatTokens(used)} of ${formatTokens(ctx.tokenBudget)} input tokens.`,
  };
}
