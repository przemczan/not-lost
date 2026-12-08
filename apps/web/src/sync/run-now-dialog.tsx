import type { JobSummary } from "@notlost/contracts";
import { Alert, Button, Checkbox, Dialog } from "@notlost/design-system";
import { useState } from "react";
import { useNavigate } from "react-router";
import { useDiskQuery } from "../disks/index.ts";
import { errorMessage, syncErrorOf } from "./sync-errors.ts";
import { useStartRun } from "./sync-queries.ts";

export type RunNowJob = Pick<JobSummary, "id" | "name" | "diskIds" | "diskLabel" | "activeRun">;

export interface RunNowDialogProps {
  job: RunNowJob;
  /** Ticks Dry run when the dialog opens, for the Dry run action. */
  dryRun?: boolean;
  onClose: () => void;
}

export const runPath = (runId: string) => `/runs/${encodeURIComponent(runId)}`;

/** The disk wakes first: said only when the disk is known to be asleep. Opening the dialog never wakes it. */
function DiskAsleepNote({ diskId, diskLabel }: { readonly diskId: string; readonly diskLabel: string }) {
  const disk = useDiskQuery(diskId);
  if (disk.data?.state.power !== "asleep") return null;
  return (
    <Alert tone="info" title={`${diskLabel} is asleep`}>
      The disk wakes first, then the run starts.
    </Alert>
  );
}

/**
 * Run now: starts a run of the job with the Dry run and Keep the disk awake ticks, then opens the run. While
 * the job already has a queued or running run (known up front, or as the server's `already-active`) it refuses
 * and offers Open run.
 */
export function RunNowDialog({ job, dryRun: initialDryRun = false, onClose }: RunNowDialogProps) {
  const navigate = useNavigate();
  const start = useStartRun();
  const [dryRun, setDryRun] = useState(initialDryRun);
  const [keepAwake, setKeepAwake] = useState(false);

  const refusal = syncErrorOf(start.error);
  const activeRunId = job.activeRun?.id ?? (refusal?.code === "already-active" ? refusal.runId : undefined);
  const otherError = start.isError && refusal?.code !== "already-active";

  if (activeRunId !== undefined) {
    return (
      <Dialog
        title={`Run ${job.name}?`}
        onClose={onClose}
        actions={
          <>
            <Button variant="secondary" onClick={onClose}>
              Close
            </Button>
            <Button onClick={() => void navigate(runPath(activeRunId))}>Open run</Button>
          </>
        }
      >
        <Alert tone="warning" title="This job is already queued or running">
          A job runs once at a time. Open its run to follow it, or run it again once it ends.
        </Alert>
      </Dialog>
    );
  }

  return (
    <Dialog
      title={`Run ${job.name}?`}
      description={`It copies the share to ${job.diskLabel}. Other runs on the disk go first.`}
      onClose={onClose}
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={start.isPending}
            onClick={() => start.mutate({ jobId: job.id, dryRun, keepAwake }, { onSuccess: ({ runId }) => void navigate(runPath(runId)) })}
          >
            {dryRun ? "Start dry run" : "Run now"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Checkbox
          label="Dry run"
          description="Shows what would be copied and deleted, and changes nothing on the disk."
          checked={dryRun}
          onChange={setDryRun}
        />
        <Checkbox
          label="Keep the disk awake"
          description="The disk stays awake after the run instead of going to sleep."
          checked={keepAwake}
          onChange={setKeepAwake}
        />
        <DiskAsleepNote diskId={job.diskIds[0] ?? ""} diskLabel={job.diskLabel} />
        {otherError && (
          <Alert tone="danger" title="Couldn't start the run">
            {errorMessage(start.error)}
          </Alert>
        )}
      </div>
    </Dialog>
  );
}
