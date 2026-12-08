import type { DiskPreparation, PreparationActivity } from "@notlost/contracts";
import { ApiError } from "../requests.ts";
import { errorMessage } from "../use-disk-action.ts";

export interface StepActivity {
  /** The step's work runs: this page sent it, or the host says so, as after coming back to the page. */
  readonly running: boolean;
  /** The host's message once the step's commands failed (a 502, written to the audit log); null otherwise. */
  readonly failure: string | null;
}

/** Where a step's work stands, from the preparation's activity and this page's own request. */
export function stepActivity(
  preparation: DiskPreparation,
  step: PreparationActivity["step"],
  request: { readonly isPending: boolean; readonly error: unknown },
): StepActivity {
  const activity = preparation.activity?.step === step ? preparation.activity : null;
  const running = request.isPending || activity?.status === "running";
  if (running) return { running, failure: null };
  if (activity?.status === "failed") return { running, failure: activity.message ?? "The host gave no reason." };
  const failed = request.error instanceof ApiError && request.error.status === 502;
  return { running, failure: failed ? errorMessage(request.error) : null };
}
