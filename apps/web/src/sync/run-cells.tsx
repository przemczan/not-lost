import type { RunSummary } from "@notlost/contracts";
import { Badge } from "@notlost/design-system";
import { Link } from "react-router";
import { formatTime } from "../ui/index.ts";
import { jobPath } from "./job-actions.tsx";
import { runPath } from "./run-now-dialog.tsx";

export const diskPath = (diskId: string) => `/disks/${encodeURIComponent(diskId)}`;

/**
 * The Disk page a run links to: its Pool's first Disk's; null once the Pool is destroyed, when the run keeps only its
 * labels (devices 0011).
 */
export function runDiskPath(run: Pick<RunSummary, "poolId" | "diskIds">): string | null {
  const diskId = run.diskIds[0];
  return run.poolId === null || diskId === undefined ? null : diskPath(diskId);
}

/** The run's Disk: a link, or its stored label as plain text once the Pool is destroyed. */
export function RunDiskName({
  run,
  className,
}: {
  readonly run: Pick<RunSummary, "poolId" | "diskIds" | "diskLabel">;
  readonly className?: string;
}) {
  const path = runDiskPath(run);
  if (path === null) return <span className={className}>{run.diskLabel}</span>;
  return (
    <Link to={path} className={className === undefined ? "hover:underline" : `${className} hover:underline`}>
      {run.diskLabel}
    </Link>
  );
}

/** The run's Pool: a link, or its stored name as plain text once the Pool is destroyed. */
export function RunPoolName({ run }: { readonly run: Pick<RunSummary, "poolId" | "poolName"> }) {
  if (run.poolId === null) return <span className="font-mono">{run.poolName}</span>;
  return (
    <Link to={`/pools/${encodeURIComponent(run.poolId)}`} className="font-mono">
      {run.poolName}
    </Link>
  );
}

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
      <RunDiskName run={run} className="type-caption text-fg-3" />
    </span>
  );
}
