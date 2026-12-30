import type { RunDetail } from "@notlost/contracts";
import { Alert, Button, Card, DescriptionList, PageHeader, type DescriptionItem } from "@notlost/design-system";
import { useState } from "react";
import { useParams } from "react-router";
import { formatSize } from "../disks/index.ts";
import { formatTime, MISSING_VALUE, PageError, PageLoading } from "../ui/index.ts";
import { CancelRunButton } from "./cancel-run.tsx";
import { RunDiskName, RunJobName, RunPoolName } from "./run-cells.tsx";
import { RunLog } from "./run-log.tsx";
import { RunNowDialog, type RunNowJob } from "./run-now-dialog.tsx";
import { DryRunAlert, RunOutcomeAlert } from "./run-outcome.tsx";
import { RunProgress } from "./run-progress.tsx";
import { RunStatusBadge } from "./run-status-badge.tsx";
import { RunSteps } from "./run-steps.tsx";
import { isActiveRun } from "./sync-cache.ts";
import { errorMessage } from "./sync-errors.ts";
import { formatCount, formatDuration, runTriggerLabels, shareSource } from "./sync-labels.ts";
import { useJob, useMarkRunSeen, useRun } from "./sync-queries.ts";

/** Run now for the run's job: the job as it is now once loaded, else as the run knew it. */
function RunJobDialog({ run, jobId, dryRun, onClose }: { run: RunDetail; jobId: string; dryRun: boolean; onClose: () => void }) {
  const job = useJob(jobId);
  const fallback: RunNowJob = { id: jobId, name: run.jobName, diskIds: run.diskIds, diskLabel: run.diskLabel, activeRun: null };
  return <RunNowDialog job={job.data ?? fallback} dryRun={dryRun} onClose={onClose} />;
}

function snapshotItem(run: RunDetail): DescriptionItem {
  const label = "Snapshot";
  if (run.dryRun) return { label, value: "None: a dry run takes no snapshot" };
  if (run.settings?.automaticSnapshots === false) return { label, value: "None: automatic snapshots are off for this job" };
  return { label, value: run.snapshotName ?? MISSING_VALUE, mono: true };
}

function summaryItems(run: RunDetail): DescriptionItem[] {
  const would = run.dryRun;
  return [
    { label: "Job", value: <RunJobName run={run} /> },
    { label: "Pool", value: <RunPoolName run={run} /> },
    { label: "Disk", value: <RunDiskName run={run} /> },
    ...(run.settings === null
      ? []
      : [
          { label: "Share", value: shareSource(run.settings), mono: true },
          { label: "Folder", value: run.settings.destinationPath, mono: true },
        ]),
    {
      label: "Trigger",
      value:
        run.scheduledFor === null ? runTriggerLabels[run.trigger] : `${runTriggerLabels[run.trigger]}, due ${formatTime(run.scheduledFor)}`,
    },
    { label: "Queued", value: formatTime(run.queuedAt) },
    { label: "Started", value: formatTime(run.startedAt) },
    { label: "Ended", value: formatTime(run.endedAt) },
    { label: "Duration", value: formatDuration(run.startedAt, run.endedAt) },
    { label: would ? "Files it would copy" : "Files copied", value: formatCount(run.filesCopied, "file") },
    { label: would ? "Data it would copy" : "Data copied", value: run.bytesCopied === null ? MISSING_VALUE : formatSize(run.bytesCopied) },
    { label: would ? "Files it would delete" : "Files deleted", value: formatCount(run.filesDeleted, "file") },
    snapshotItem(run),
  ];
}

function ProgressCard({ run }: { readonly run: RunDetail }) {
  return (
    <Card title={run.status === "queued" ? "Waiting" : "Progress"}>
      <div className="flex flex-col gap-3">
        {run.status === "queued" && <p className="m-0 type-body text-fg-2">It runs after the runs before it on {run.diskLabel} end.</p>}
        <RunProgress run={run} />
      </div>
    </Card>
  );
}

type OpenDialog = { dryRun: boolean } | null;

function RunView({ run }: { readonly run: RunDetail }) {
  const markSeen = useMarkRunSeen();
  const [dialog, setDialog] = useState<OpenDialog>(null);
  const active = isActiveRun(run);
  const jobId = run.jobId;
  const canRunAgain = jobId !== null && (run.status === "failed" || run.status === "skipped" || run.status === "cancelled");
  // Run now after a dry run that went through: the real run, Dry run unticked.
  const runNow = jobId !== null && run.dryRun && run.status === "succeeded" ? () => setDialog({ dryRun: false }) : undefined;

  return (
    <>
      <PageHeader
        title={`Run of ${run.jobName}`}
        meta={<RunStatusBadge run={run} />}
        description={`Queued ${formatTime(run.queuedAt)} · ${run.diskLabel}`}
        actions={
          <div className="flex items-center gap-2">
            {run.notice && (
              <Button variant="secondary" loading={markSeen.isPending} onClick={() => markSeen.mutate(run.id)}>
                Mark seen
              </Button>
            )}
            {active && <CancelRunButton run={run} />}
            {canRunAgain && <Button onClick={() => setDialog({ dryRun: run.dryRun })}>Run again</Button>}
          </div>
        }
      />
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="flex flex-col gap-4 lg:col-span-2">
          {markSeen.isError && (
            <Alert tone="danger" title="Couldn't mark the run seen">
              {errorMessage(markSeen.error)}
            </Alert>
          )}
          <RunOutcomeAlert run={run} />
          <DryRunAlert run={run} onRunNow={runNow} />
          {active && <ProgressCard run={run} />}
          <Card title="Steps">
            <RunSteps run={run} />
          </Card>
          <RunLog run={run} />
        </div>
        <Card title="Summary">
          <DescriptionList layout="stacked" items={summaryItems(run)} />
        </Card>
      </div>
      {dialog !== null && jobId !== null && <RunJobDialog run={run} jobId={jobId} dryRun={dialog.dryRun} onClose={() => setDialog(null)} />}
    </>
  );
}

/** `/runs/:runId`: one run: its steps, live progress, outcome and log. */
export function RunPage() {
  const { runId = "" } = useParams();
  const run = useRun(runId);
  const data = run.data;
  // Keyed by the run: Run again and Run now open another run on this same route, which must start afresh (no open
  // dialog, no older log pages, no stream state of the run before).
  if (data !== undefined) return <RunView key={data.id} run={data} />;
  return (
    <>
      <PageHeader title="Run" />
      {run.isPending && <PageLoading label="Loading run…" />}
      {run.isError && <PageError title="Couldn't load the run" error={run.error} onRetry={() => void run.refetch()} />}
    </>
  );
}
