import type { UpcomingRun } from "@notlost/contracts";
import { Alert, Button, Card } from "@notlost/design-system";
import { Link } from "react-router";
import { useNow } from "../disks/index.ts";
import { diskPath, errorMessage, jobPath, UPCOMING_REFRESH_MS, useUpcomingRuns } from "../sync/index.ts";
import { formatTime, MISSING_VALUE } from "../ui/index.ts";

/** How many scheduled runs the Overview lists. */
export const NEXT_SCHEDULED_RUNS = 5;

const SYNC_JOBS_PATH = "/jobs";

/**
 * The next scheduled runs, soonest first. They are asked for again when a run ends or a job changes, and every
 * minute; a time that has passed drops off at once.
 */
export function useNextScheduledRuns() {
  const upcoming = useUpcomingRuns({ limit: NEXT_SCHEDULED_RUNS }, { refreshMs: UPCOMING_REFRESH_MS });
  const now = useNow(upcoming.data !== undefined);
  const runs = upcoming.data?.runs.filter((run) => Date.parse(run.at) > now);
  return { upcoming, runs };
}

function ScheduledRunRow({ run, diskLabel }: { readonly run: UpcomingRun; readonly diskLabel: string | undefined }) {
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
      <span className="flex flex-col">
        <Link to={jobPath(run.jobId)} className="type-label text-fg-1 hover:underline">
          {run.jobName}
        </Link>
        <Link to={diskPath(run.diskIds[0] ?? "")} className="type-caption text-fg-3 hover:underline">
          {diskLabel ?? MISSING_VALUE}
        </Link>
      </span>
      <span className="type-body-sm text-fg-2">{formatTime(run.at)}</span>
    </li>
  );
}

export interface NextScheduledRunsProps {
  /** The disks' labels by id: a scheduled run names only its disk's id. */
  diskLabels: ReadonlyMap<string, string>;
}

/** The next 5 scheduled runs of every disk, in the host's time zone. Its failure stays in its own card. */
export function NextScheduledRuns({ diskLabels }: NextScheduledRunsProps) {
  const { upcoming, runs } = useNextScheduledRuns();
  return (
    <Card title="Next scheduled runs">
      {upcoming.isPending && <p className="m-0 type-body text-fg-2">Loading the schedule…</p>}
      {upcoming.isError && runs === undefined && (
        <Alert
          tone="danger"
          title="Couldn't load the scheduled runs"
          action={
            <Button variant="secondary" size="sm" onClick={() => void upcoming.refetch()}>
              Try again
            </Button>
          }
        >
          {errorMessage(upcoming.error)}
        </Alert>
      )}
      {runs !== undefined &&
        (runs.length === 0 ? (
          <p className="m-0 type-body text-fg-3">
            No scheduled runs.{" "}
            <Link to={SYNC_JOBS_PATH} className="type-label hover:underline">
              Sync jobs
            </Link>
          </p>
        ) : (
          <ol aria-label="Next scheduled runs" className="m-0 flex list-none flex-col gap-3 p-0">
            {runs.map((run) => (
              <ScheduledRunRow key={run.jobId} run={run} diskLabel={diskLabels.get(run.diskIds[0] ?? "")} />
            ))}
          </ol>
        ))}
    </Card>
  );
}
