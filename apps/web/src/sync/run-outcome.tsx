import type { RunDetail } from "@notlost/contracts";
import { Alert, Button } from "@notlost/design-system";
import { Link } from "react-router";
import { formatTime } from "../ui/index.ts";
import { diskPath } from "./run-cells.tsx";
import { runErrorLabels, runSkipReasonLabels, runWarningText } from "./sync-labels.ts";

/** Failures a disk problem caused: the disk's page says what to do (such as Import anyway). */
const diskErrors = new Set(["wake-failed", "locked"]);

function FailedAlert({ run }: { readonly run: RunDetail }) {
  const error = run.error;
  if (error === null) {
    return (
      <Alert tone="danger" title="The run failed">
        {runErrorLabels.failed}
      </Alert>
    );
  }
  return (
    <Alert tone="danger" title={error.code === "interrupted" ? "The run was interrupted" : "The run failed"}>
      <span className="block">{runErrorLabels[error.code]}</span>
      {error.message !== "" && <span className="block font-mono">{error.message}</span>}
      {diskErrors.has(error.code) && (
        <Link to={diskPath(run.diskId)} className="hover:underline">
          Open {run.diskLabel}
        </Link>
      )}
    </Alert>
  );
}

/** How the run ended, as an alert: failed, interrupted, skipped, a warning or cancelled; nothing while it runs or after it succeeded. */
export function RunOutcomeAlert({ run }: { readonly run: RunDetail }) {
  switch (run.status) {
    case "failed":
      return <FailedAlert run={run} />;
    case "skipped":
      return (
        <Alert tone="warning" title="The run was skipped">
          {run.skipReason !== null && <span className="block">{runSkipReasonLabels[run.skipReason]}</span>}
          {run.scheduledFor !== null && <span className="block">Scheduled for {formatTime(run.scheduledFor)}</span>}
        </Alert>
      );
    case "cancelled":
      return (
        <Alert tone="neutral" title="The run was cancelled">
          The files copied so far stay, and the next run continues them.
        </Alert>
      );
    case "succeeded":
      return run.warning === null ? null : (
        <Alert tone="warning" title="The run succeeded with a warning">
          {runWarningText(run.warning)}
        </Alert>
      );
    default:
      return null;
  }
}

/** A dry run changes nothing: its counts are what a run would copy and delete. Run now starts the real one. */
export function DryRunAlert({ run, onRunNow }: { readonly run: RunDetail; readonly onRunNow: (() => void) | undefined }) {
  if (!run.dryRun) return null;
  return (
    <Alert
      tone="info"
      title="Dry run"
      action={
        onRunNow === undefined ? undefined : (
          <Button variant="secondary" size="sm" onClick={onRunNow}>
            Run now
          </Button>
        )
      }
    >
      Nothing on the disk was changed and no snapshot was taken. The counts are what a run would copy and delete.
    </Alert>
  );
}
