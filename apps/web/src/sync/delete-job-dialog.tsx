import type { JobSummary } from "@notlost/contracts";
import { Alert, Button, Dialog } from "@notlost/design-system";
import { errorMessage } from "./sync-errors.ts";
import { useDeleteJob } from "./sync-queries.ts";

export interface DeleteJobDialogProps {
  job: Pick<JobSummary, "id" | "name">;
  onClose: () => void;
  onDeleted?: () => void;
}

/** Asks before deleting a job; the delete goes to the audit log. */
export function DeleteJobDialog({ job, onClose, onDeleted }: DeleteJobDialogProps) {
  const remove = useDeleteJob();
  return (
    <Dialog
      tone="danger"
      title={`Delete ${job.name}?`}
      description="The job stops running. Its runs stay in Run history and the files on the disk stay. This action is recorded in the audit log."
      onClose={onClose}
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            loading={remove.isPending}
            onClick={() =>
              remove.mutate(job.id, {
                onSuccess: () => {
                  onClose();
                  onDeleted?.();
                },
              })
            }
          >
            Delete job
          </Button>
        </>
      }
    >
      {remove.isError && (
        <Alert tone="danger" title="Couldn't delete the job">
          {errorMessage(remove.error)}
        </Alert>
      )}
    </Dialog>
  );
}
