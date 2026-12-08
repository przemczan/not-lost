import type { RunSummary } from "@notlost/contracts";
import { Badge } from "@notlost/design-system";
import { Link } from "react-router";
import { formatTime } from "../ui/index.ts";
import { jobPath } from "./job-actions.tsx";
import { runPath } from "./run-now-dialog.tsx";

export const diskPath = (diskId: string) => `/disks/${encodeURIComponent(diskId)}`;

/** The Disk page a run or job of a Pool links to: its first Disk's. */
export const firstDiskId = (item: { readonly diskIds: readonly string[] }): string => item.diskIds[0] ?? "";

/** The run, named by when it was queued, linking to it. */
export function RunLinkCell({ run }: { readonly run: Pick<RunSummary, "id" | "queuedAt"> }) {
  return (
    <Link to={runPath(run.id)} className="type-label text-fg-1 hover:underline">
      {formatTime(run.queuedAt)}
    </Link>
  );
}

/** The run's job: a link, or its stored name marked deleted once the job is gone. */
export function RunJobName({ run }: { readonly run: Pick<RunSummary, "jobId" | "jobName"> }) {
  if (run.jobId === null) {
    return (
      <span className="inline-flex items-center gap-1.5">
        <span>{run.jobName}</span>
        <Badge tone="neutral" size="sm">
          Job deleted
        </Badge>
      </span>
    );
  }
  return (
    <Link to={jobPath(run.jobId)} className="hover:underline">
      {run.jobName}
    </Link>
  );
}

/** The job with its disk below. */
export function RunJobCell({ run }: { readonly run: RunSummary }) {
  return (
    <span className="flex flex-col">
      <RunJobName run={run} />
      <Link to={diskPath(firstDiskId(run))} className="type-caption text-fg-3 hover:underline">
        {run.diskLabel}
      </Link>
    </span>
  );
}
