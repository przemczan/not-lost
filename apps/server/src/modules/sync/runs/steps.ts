import type { RunStep, RunStepOutcome } from "@notlost/contracts";
import type { StoredRunStep } from "@notlost/core";

/** Ends the step that is still open, if any. */
export function closeOpenStep(steps: readonly StoredRunStep[], outcome: RunStepOutcome, at: string): StoredRunStep[] {
  const last = steps.at(-1);
  if (last === undefined || last.endedAt !== null) return [...steps];
  return [...steps.slice(0, -1), { ...last, endedAt: at, outcome }];
}

/** Ends the open step with `previousOutcome` and starts `step`. */
export function withStep(steps: readonly StoredRunStep[], step: RunStep, at: string, previousOutcome: RunStepOutcome): StoredRunStep[] {
  return [...closeOpenStep(steps, previousOutcome, at), { step, startedAt: at, endedAt: null, outcome: null }];
}

/** The Timeline's steps: Snapshot and Pruning only when an after-run hook will run them. */
export function plannedSteps(hasAfterRunHooks: boolean, dryRun: boolean): RunStep[] {
  const afterRun: RunStep[] = hasAfterRunHooks && !dryRun ? ["snapshot", "pruning"] : [];
  return ["waking", "mounting", "copying", ...afterRun, "finishing"];
}

export const STEP_TEXT: Readonly<Record<RunStep, string>> = {
  queued: "Queued.",
  waking: "Waking the disk.",
  mounting: "Mounting the share.",
  copying: "Copying.",
  snapshot: "Taking a snapshot.",
  pruning: "Pruning snapshots.",
  finishing: "Finishing.",
};
