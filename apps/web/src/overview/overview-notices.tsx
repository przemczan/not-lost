import type { PoolSummary, RunPage, RunSummary } from "@notlost/contracts";
import { Alert } from "@notlost/design-system";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { LostMirrorDisk, poolPath } from "../pools/index.ts";
import {
  dropNotice,
  errorMessage,
  isCausedByDisk,
  jobPath,
  runNotice,
  runDiskPath,
  runPath,
  syncErrorOf,
  useMarkRunSeen,
  useStartRun,
} from "../sync/index.ts";
import { formatTime, NoticeAlert, RouterButtonLink } from "../ui/index.ts";

/** Where the notices past the first page are. */
export const RUN_HISTORY_PATH = "/runs";

const linkClass = "hover:underline";

/** Run again: the same job with the run's own Dry run choice; a job already queued or running offers Open run instead. */
function useRunAgain(run: RunSummary) {
  const start = useStartRun();
  const refusal = syncErrorOf(start.error);
  const activeRunId = refusal?.code === "already-active" ? refusal.runId : undefined;
  const jobId = run.jobId;
  const offered = jobId !== null && (run.status === "failed" || run.status === "skipped") && activeRunId === undefined;
  return {
    onRunAgain: offered ? () => start.mutate({ jobId, dryRun: run.dryRun, keepAwake: false }) : undefined,
    activeRunId,
    error: start.isError && refusal?.code !== "already-active" ? errorMessage(start.error) : undefined,
  };
}

function OverviewNotice({ run }: { readonly run: RunSummary }) {
  const queryClient = useQueryClient();
  const markSeen = useMarkRunSeen();
  const runAgain = useRunAgain(run);
  const notice = runNotice(run);
  if (notice === null) return null;
  const diskPath = runDiskPath(run);

  return (
    <NoticeAlert
      kind={notice.kind}
      title={`${run.jobName} to ${run.diskLabel} ${notice.outcome}`}
      onMarkSeen={() => markSeen.mutate(run.id, { onSuccess: () => dropNotice(queryClient, run.id) })}
      {...(runAgain.onRunAgain === undefined ? {} : { onRunAgain: runAgain.onRunAgain })}
    >
      <span className="flex flex-col gap-1.5">
        {notice.text !== null && <span>{notice.text}</span>}
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>{formatTime(run.endedAt ?? run.queuedAt)}</span>
          <Link to={runPath(run.id)} className={linkClass}>
            View run
          </Link>
          {run.jobId === null ? (
            <span>The job was deleted</span>
          ) : (
            <Link to={jobPath(run.jobId)} className={linkClass}>
              View job
            </Link>
          )}
          {isCausedByDisk(run) && diskPath !== null && (
            <Link to={diskPath} className={linkClass}>
              Open {run.diskLabel}
            </Link>
          )}
        </span>
        {runAgain.activeRunId !== undefined && (
          <span className="flex flex-wrap items-center gap-2">
            <span>The job is already queued or running.</span>
            <RouterButtonLink to={runPath(runAgain.activeRunId)} variant="secondary" size="sm">
              Open run
            </RouterButtonLink>
          </span>
        )}
        {runAgain.error !== undefined && <span>Couldn't start the run: {runAgain.error}</span>}
        {markSeen.isError && <span>Couldn't mark the run seen: {errorMessage(markSeen.error)}</span>}
      </span>
    </NoticeAlert>
  );
}

const mirrorTitles = { "pool-degraded": "is degraded", "pool-incomplete": "is missing its other disk" } as const;

export interface MirrorTrouble {
  pool: PoolSummary;
  title: string;
  message: string;
}

/** The Pools with a Mirror member missing or not added (devices 0007), once each though a Mirror is on two Disks. */
export function mirrorTroubles(disks: readonly { pools: readonly PoolSummary[] }[]): MirrorTrouble[] {
  const troubles = new Map<string, MirrorTrouble>();
  for (const pool of disks.flatMap((disk) => disk.pools)) {
    const problem = pool.problem;
    if (problem === null || troubles.has(pool.id)) continue;
    if (problem.code === "pool-degraded" || problem.code === "pool-incomplete") {
      troubles.set(pool.id, { pool, title: `Pool ${pool.name} ${mirrorTitles[problem.code]}`, message: problem.message });
    }
  }
  return [...troubles.values()];
}

/** One warning per troubled Mirror, with its message and a link to its Pool page. */
export function MirrorNotices({ troubles }: { readonly troubles: readonly MirrorTrouble[] }) {
  return (
    <section aria-label="Pool notices" className="flex flex-col gap-3">
      {troubles.map(({ pool, title, message }) => (
        <Alert
          key={pool.id}
          tone="warning"
          title={title}
          action={pool.problem?.code === "pool-incomplete" ? <LostMirrorDisk pool={pool} /> : undefined}
        >
          <span className="flex flex-col gap-1.5">
            <span>{message}</span>
            <Link to={poolPath(pool.id)} className={linkClass}>
              Open {pool.name}
            </Link>
          </span>
        </Alert>
      ))}
    </section>
  );
}

/** One alert per unseen notice of the first page, newest first, and a line to Run history for the rest. */
export function OverviewNotices({ page }: { readonly page: RunPage }) {
  const more = page.counts.notices - page.runs.length;
  return (
    <section aria-label="Notices" className="flex flex-col gap-3">
      {page.runs.map((run) => (
        <OverviewNotice key={run.id} run={run} />
      ))}
      {page.pageCount > 1 && more > 0 && (
        <p className="m-0 type-body-sm text-fg-2">
          {more === 1 ? "1 more notice" : `${more} more notices`} in{" "}
          <Link to={RUN_HISTORY_PATH} className="type-label hover:underline">
            Run history
          </Link>
        </p>
      )}
    </section>
  );
}
