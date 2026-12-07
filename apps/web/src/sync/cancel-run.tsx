import type { RunSummary } from "@notlost/contracts";
import { Alert, Button, Dialog } from "@notlost/design-system";
import { useState } from "react";
import { errorMessage, syncErrorOf } from "./sync-errors.ts";
import { useCancelRun } from "./sync-queries.ts";

/** Why the server refused to cancel, as the screen says it. */
function cancelRefusal(error: unknown): string {
  switch (syncErrorOf(error)?.code) {
    case "finishing":
      return "The run is finishing, so it can't be cancelled now.";
    case "not-cancellable":
      return "The run has already ended, so there is nothing to cancel.";
    default:
      return errorMessage(error);
  }
}

export interface CancelRunButtonProps {
  run: Pick<RunSummary, "id" | "jobName" | "status">;
  size?: "sm" | "md";
  /** The button's accessible name where several runs are listed: "Cancel run of Photos". */
  label?: string;
}

/** Cancel run on a queued or running run, after a confirm dialog; a refusal (409) stays in the dialog. */
export function CancelRunButton({ run, size = "md", label }: CancelRunButtonProps) {
  const [open, setOpen] = useState(false);
  const cancel = useCancelRun();
  const close = () => {
    setOpen(false);
    cancel.reset();
  };
  const queued = run.status === "queued";

  return (
    <>
      <Button variant="secondary" size={size} aria-label={label} onClick={() => setOpen(true)}>
        Cancel run
      </Button>
      <Dialog
        open={open}
        tone="danger"
        title={`Cancel the run of ${run.jobName}?`}
        description={
          queued ? "It leaves the queue and doesn't run." : "The copy stops. The files copied so far stay, and the next run continues them."
        }
        onClose={close}
        actions={
          <>
            <Button variant="secondary" onClick={close}>
              Keep it
            </Button>
            <Button variant="danger" loading={cancel.isPending} onClick={() => cancel.mutate(run.id, { onSuccess: close })}>
              Cancel run
            </Button>
          </>
        }
      >
        {cancel.isError && (
          <Alert tone="danger" title="Couldn't cancel the run">
            {cancelRefusal(cancel.error)}
          </Alert>
        )}
      </Dialog>
    </>
  );
}
