import type { DiskSummary, RunPage } from "@notlost/contracts";
import { Alert, Button, Card, CopyField, EmptyState, PageHeader } from "@notlost/design-system";
import { useNavigate } from "react-router";
import { ADD_DISK_PATH, DiskConnectionContext, PREPARE_DISK_PATH, useDiskEvents, useDisksQuery } from "../disks/index.ts";
import { ScheduleTimeline, useNotices } from "../sync/index.ts";
import { formatTime, PageError, PageLoading } from "../ui/index.ts";
import { DiskCards } from "./disk-cards.tsx";
import { queuesByDisk, useActiveRuns } from "./disk-queues.ts";
import { NextScheduledRuns, useNextScheduledRuns } from "./next-scheduled-runs.tsx";
import { mirrorTroubles, MirrorNotices, OverviewNotices } from "./overview-notices.tsx";
import { RunningNow, scanningPools } from "./running-now.tsx";

/** The command that brings nas-sync's jobs over, shown to a new install. */
export const MIGRATE_NAS_SYNC_COMMAND = "sudo notlost migrate-nas-sync <config.json>";

function NoDisksYet({ onAddDisk, onPrepareDisk }: { readonly onAddDisk: () => void; readonly onPrepareDisk: () => void }) {
  return (
    <div className="flex flex-col gap-4">
      <Card>
        <EmptyState
          icon="hard-drive"
          title="No disks yet"
          description="Add a disk that already has a ZFS pool, or prepare a new one."
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Button variant="secondary" onClick={onPrepareDisk}>
                Prepare a disk
              </Button>
              <Button onClick={onAddDisk}>Add disk</Button>
            </div>
          }
        />
      </Card>
      <Card title="Moving from nas-sync?" subtitle="Run this on the NAS to bring your nas-sync jobs and disks over.">
        <CopyField label="Command" value={MIGRATE_NAS_SYNC_COMMAND} />
      </Card>
    </div>
  );
}

/** Nothing needs attention: no notice and nothing queued or running. */
function AllQuiet() {
  const next = useNextScheduledRuns().runs?.[0];
  return (
    <Alert tone="success" title="All quiet">
      {next === undefined
        ? "Nothing needs your attention."
        : `Nothing needs your attention. Next run: ${next.jobName} at ${formatTime(next.at)}.`}
    </Alert>
  );
}

interface OverviewContentProps {
  disks: readonly DiskSummary[];
  notices: RunPage;
  activeRuns: RunPage;
}

function OverviewContent({ disks, notices, activeRuns }: OverviewContentProps) {
  const queues = queuesByDisk(activeRuns.runs);
  const diskLabels = new Map(disks.map((disk) => [disk.id, disk.label]));
  const mirrors = mirrorTroubles(disks);
  const quiet = notices.runs.length === 0 && queues.length === 0 && mirrors.length === 0;
  return (
    <div className="flex flex-col gap-6">
      {mirrors.length > 0 && <MirrorNotices troubles={mirrors} />}
      {quiet ? <AllQuiet /> : <OverviewNotices page={notices} />}
      <div className="grid items-start gap-4 lg:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-4 lg:col-span-2">
          <RunningNow queues={queues} scans={scanningPools(disks)} />
          <ScheduleTimeline defaultWindow="day" showSyncJobsLink />
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <NextScheduledRuns diskLabels={diskLabels} />
          <DiskCards disks={disks} queues={queues} />
        </div>
      </div>
    </div>
  );
}

function Overview() {
  const navigate = useNavigate();
  const disks = useDisksQuery();
  const notices = useNotices();
  const activeRuns = useActiveRuns();
  const upcoming = useNextScheduledRuns().upcoming;
  const addDisk = () => void navigate(ADD_DISK_PATH);
  const queries = [disks, notices, activeRuns];
  // A failed refetch keeps what each query has: the event streams or the polling bring it up to date again.
  const failed = queries.find((query) => query.isError && query.data === undefined);
  const retryAll = () => {
    for (const query of [...queries, upcoming]) void query.refetch();
  };

  return (
    <>
      <PageHeader
        title="Overview"
        description="What needs your attention across your disks."
        actions={<Button onClick={addDisk}>Add disk</Button>}
      />
      {failed !== undefined ? (
        <PageError title="Couldn't load the overview" error={failed.error} onRetry={retryAll} />
      ) : disks.data === undefined || notices.data === undefined || activeRuns.data === undefined ? (
        <PageLoading label="Loading the overview…" />
      ) : disks.data.disks.length === 0 ? (
        <NoDisksYet onAddDisk={addDisk} onPrepareDisk={() => void navigate(PREPARE_DISK_PATH)} />
      ) : (
        <OverviewContent disks={disks.data.disks} notices={notices.data} activeRuns={activeRuns.data} />
      )}
    </>
  );
}

/** `/`: what needs attention across every disk, live from the disk and run streams. */
export function OverviewPage() {
  return (
    <DiskConnectionContext value={useDiskEvents()}>
      <Overview />
    </DiskConnectionContext>
  );
}
