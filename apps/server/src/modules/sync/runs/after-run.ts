import type { RunWarning } from "@notlost/contracts";
import type { AfterRunContext, AfterRunHook } from "../types.ts";
import { messageOf } from "./helper-calls.ts";

export interface AfterRunReport {
  warning(warning: RunWarning): void;
  snapshot(dataset: string, name: string): void;
}

/**
 * Runs the hooks in the order they were registered. A hook that throws or warns sets a warning and the next one
 * still runs; once the signal is aborted no further hook starts, and the ones left out are a warning.
 */
export async function runAfterRunHooks(
  hooks: ReadonlyMap<string, AfterRunHook>,
  context: AfterRunContext,
  report: AfterRunReport,
): Promise<void> {
  for (const [name, hook] of hooks) {
    if (context.signal.aborted) {
      // Such as a Cancel that came as rsync finished anyway: the run succeeds, but without these steps it must say so.
      const names = [...hooks.keys()];
      const skipped = names.slice(names.indexOf(name)).join(", ");
      report.warning({
        code: "after-run-skipped",
        message: `The after-run steps did not run (${skipped}): the run was cancelled or the server stopped.`,
      });
      return;
    }
    try {
      const outcome = await hook(context);
      if (!outcome) continue;
      if (outcome.snapshot !== undefined) report.snapshot(outcome.snapshot.dataset, outcome.snapshot.name);
      if (outcome.warning !== undefined) report.warning(outcome.warning);
    } catch (error) {
      report.warning({ code: "after-run-failed", message: `${name}: ${messageOf(error)}` });
    }
  }
}
