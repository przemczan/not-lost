import type { PoolDetail, PoolMember, PoolScan, PoolStatusMember, PoolStatusView } from "@notlost/contracts";
import {
  Alert,
  Badge,
  Button,
  Card,
  DataTable,
  DescriptionList,
  ProgressBar,
  QuotaMeter,
  type DataTableColumn,
} from "@notlost/design-system";
import { Link, useNavigate } from "react-router";
import { ADD_DISK_PATH, errorMessage, formatSize, ImportAnyway, partitionLabel } from "../disks/index.ts";
import { diskPath, DiskNextRun, DiskQueueCard, DiskRecentRuns } from "../sync/index.ts";
import { formatTime, MISSING_VALUE } from "../ui/index.ts";
import {
  damagedFilesLine,
  healthStateLabels,
  healthStateTones,
  isPoolImported,
  lastScanLine,
  poolLayoutLine,
  scanTitles,
} from "./pool-labels.ts";
import { usePool } from "./pool-layout.tsx";
import { usePoolStatusQuery } from "./pool-queries.ts";
import type { PoolActions } from "./use-pool-actions.ts";

function DiskName({
  diskId,
  label,
  fallback,
}: {
  readonly diskId: string | null;
  readonly label: string | null;
  readonly fallback: string;
}) {
  if (diskId === null) return <span className="text-fg-2">{label ?? fallback}</span>;
  return (
    <Link to={diskPath(diskId)} className="type-label text-fg-1 hover:underline">
      {label ?? diskId}
    </Link>
  );
}

const placeOf = (member: PoolMember | undefined) => (member === undefined ? null : partitionLabel(member)) ?? MISSING_VALUE;

/** The Pool's problem, in the words of Pool › Overview. */
function PoolProblem({ pool, actions }: { readonly pool: PoolDetail; readonly actions: PoolActions }) {
  const navigate = useNavigate();
  const problem = pool.problem;
  if (problem === null) return null;
  switch (problem.code) {
    case "pool-in-use-elsewhere":
      return <ImportAnyway poolId={pool.id} problem={problem} />;
    case "export-failed":
      return (
        <Alert
          tone="warning"
          title="Export failed"
          action={
            <Button variant="secondary" size="sm" loading={actions.exportPool.write.isPending} onClick={actions.exportPool.start}>
              Try again
            </Button>
          }
        >
          {problem.message} The pool stays imported and its disks stay awake.
        </Alert>
      );
    case "unsupported-layout":
      return (
        <Alert tone="danger" title="Unsupported layout">
          NotLost manages Single and two-way Mirror pools only, and won't import {pool.name}. {problem.message}
        </Alert>
      );
    case "locked":
      return (
        <Alert tone="info" title="This pool is encrypted">
          The pool is locked. NotLost v1 doesn't unlock encrypted pools. {problem.message}
        </Alert>
      );
    case "pool-degraded":
      return (
        <Alert tone="warning" title="Pool degraded">
          {problem.message}
        </Alert>
      );
    case "pool-incomplete":
      return (
        <Alert
          tone="warning"
          title="Pool incomplete"
          action={
            <Button variant="secondary" size="sm" onClick={() => void navigate(ADD_DISK_PATH)}>
              Add disk
            </Button>
          }
        >
          {problem.message}
        </Alert>
      );
    case "stale-mirror-disk":
      return (
        <Alert tone="danger" title="Stale disk">
          {problem.message}
        </Alert>
      );
    case "unknown-member":
      return (
        <Alert tone="danger" title="Changed outside NotLost">
          {problem.message}
        </Alert>
      );
    default:
      return (
        <Alert
          tone="danger"
          title="Something went wrong"
          action={
            isPoolImported(pool.state) ? null : (
              <Button variant="secondary" size="sm" loading={actions.wake.isPending} onClick={() => actions.wake.mutate()}>
                Try again
              </Button>
            )
          }
        >
          {problem.message}
        </Alert>
      );
  }
}

/** A failed Wake, Sleep, Export or scrub, with the server's message. */
function ActionErrors({ actions }: { readonly actions: PoolActions }) {
  const failures = [
    { title: "Couldn't wake the pool", write: actions.wake, open: true },
    { title: "Couldn't put the pool to sleep", write: actions.sleepPool.write, open: actions.sleepPool.ask === null },
    { title: "Couldn't export the pool", write: actions.exportPool.write, open: actions.exportPool.ask === null },
    { title: "Couldn't change the scrub", write: actions.scrub, open: true },
  ];
  return failures.map(({ title, write, open }) =>
    write.isError && open ? (
      <Alert key={title} tone="danger" title={title}>
        {errorMessage(write.error)}
      </Alert>
    ) : null,
  );
}

/** A disk's state in the Status card; one the Pool was imported without says since when (devices 0007). */
function MemberState({ member }: { readonly member: PoolStatusMember }) {
  const since = member.missingSince === null ? null : `Missing since ${formatTime(member.missingSince)}`;
  if (member.device === null) return <Badge tone="danger">{since ?? "Missing"}</Badge>;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Badge tone={healthStateTones[member.state]}>{healthStateLabels[member.state]}</Badge>
      {since !== null && <span className="type-caption text-fg-3">{since}</span>}
    </span>
  );
}

function memberColumns(pool: PoolDetail): DataTableColumn<PoolStatusMember>[] {
  const stored = (member: PoolStatusMember) => pool.members.find((item) => item.diskId !== null && item.diskId === member.diskId);
  return [
    {
      key: "disk",
      header: "Disk",
      render: (member) => <DiskName diskId={member.diskId} label={member.diskLabel} fallback={member.device ?? "Unknown disk"} />,
    },
    { key: "place", header: "Partition", render: (member) => placeOf(stored(member)) },
    {
      key: "state",
      header: "State",
      render: (member) => <MemberState member={member} />,
    },
    { key: "read", header: "Read", align: "right", mono: true, render: (member) => member.readErrors },
    { key: "write", header: "Write", align: "right", mono: true, render: (member) => member.writeErrors },
    { key: "checksum", header: "Checksum", align: "right", mono: true, render: (member) => member.checksumErrors },
  ];
}

const storedColumns: DataTableColumn<PoolMember>[] = [
  {
    key: "disk",
    header: "Disk",
    render: (member) => <DiskName diskId={member.diskId} label={member.diskLabel} fallback="A disk not added yet" />,
  },
  { key: "place", header: "Partition", render: (member) => placeOf(member) },
  {
    key: "missing",
    header: "Missing",
    render: (member) =>
      member.missingSince === null ? null : <Badge tone="warning">Missing since {formatTime(member.missingSince)}</Badge>,
  },
];

function ImportedStatus({ pool, status }: { readonly pool: PoolDetail; readonly status: PoolStatusView }) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={healthStateTones[status.state]} dot>
          {healthStateLabels[status.state]}
        </Badge>
        <span className="type-caption text-fg-3">Read {formatTime(status.readAt)}</span>
      </div>
      <DataTable columns={memberColumns(pool)} rows={[...status.members]} rowKey="vdevGuid" density="compact" caption="The pool's disks" />
      {status.dataErrors === 0 ? (
        <p className="m-0 type-body text-fg-2">{damagedFilesLine(0)}</p>
      ) : (
        <p className="m-0 type-body text-danger-fg">
          {damagedFilesLine(status.dataErrors)}
          {status.message === null ? "" : `: ${status.message}`}
        </p>
      )}
      {status.dataErrors === 0 && status.message !== null && <p className="m-0 type-body-sm text-fg-3">{status.message}</p>}
    </div>
  );
}

function StatusCard({ pool }: { readonly pool: PoolDetail }) {
  const query = usePoolStatusQuery(pool);
  const status = query.data?.status ?? null;
  const imported = isPoolImported(pool.state);
  return (
    <Card title="Status">
      {imported && status !== null ? (
        <ImportedStatus pool={pool} status={status} />
      ) : imported && query.isError ? (
        <Alert tone="danger" title="Couldn't read the pool's status">
          {errorMessage(query.error)}
        </Alert>
      ) : imported ? (
        // Just woken: the status read queued behind the wake hasn't answered yet.
        <p className="m-0 type-body text-fg-2">Reading the pool's status…</p>
      ) : (
        <div className="flex flex-col gap-3">
          <DataTable
            columns={storedColumns}
            rows={[...pool.members]}
            rowKey={(member) => member.vdevGuid ?? member.diskId ?? member.partitionUuid ?? "member"}
            density="compact"
            caption="The pool's disks"
          />
          <p className="m-0 type-body text-fg-3">Wake the pool to read its status.</p>
        </div>
      )}
    </Card>
  );
}

function RunningScan({
  kind,
  progress,
  startedAt,
  scan,
  actions,
}: {
  readonly kind: PoolScan["kind"];
  readonly progress: number;
  readonly startedAt: string;
  readonly scan: PoolScan | null;
  readonly actions: PoolActions;
}) {
  const percent = Math.round(progress * 100);
  const name = kind === "scrub" ? "Scrub" : "Resilver";
  return (
    <div className="flex flex-col gap-3">
      <ProgressBar label={`${name} progress`} value={percent} valueText={`${percent}%`} />
      <p className="m-0 type-body text-fg-2">
        {percent}% · started {formatTime(startedAt)}
        {scan === null
          ? ""
          : ` · ${formatSize(scan.bytesRepaired)} repaired, ${scan.errors === 1 ? "1 error" : `${scan.errors} errors`} so far`}
      </p>
      <p className="m-0 type-body-sm text-fg-3">The pool stays awake until it ends.</p>
      {kind === "scrub" && (
        <div>
          <Button variant="secondary" size="sm" loading={actions.scrub.isPending} onClick={() => actions.scrub.mutate("stop")}>
            Stop scrub
          </Button>
        </div>
      )}
    </div>
  );
}

function ScrubCard({ pool, actions }: { readonly pool: PoolDetail; readonly actions: PoolActions }) {
  const status = usePoolStatusQuery(pool).data?.status ?? null;
  const imported = isPoolImported(pool.state);
  // The progress comes live with the Pool; the bytes repaired and errors with the last status read.
  const live = pool.scan;
  const read = status?.scan ?? null;
  const running = live ?? (read?.state === "running" ? read : null);
  const title = running === null ? "Scrub" : scanTitles[running.kind];
  return (
    <Card title={title}>
      {!imported ? (
        <p className="m-0 type-body text-fg-3">Wake the pool to see its last scrub.</p>
      ) : running !== null ? (
        <RunningScan
          kind={running.kind}
          progress={running.progress}
          startedAt={running.startedAt}
          scan={read?.state === "running" ? read : null}
          actions={actions}
        />
      ) : (
        <div className="flex flex-col gap-3">
          <p className="m-0 type-body text-fg-2">
            {status === null ? "Reading the pool's last scrub…" : read === null ? "Not scrubbed yet." : lastScanLine(read)}
          </p>
          <div>
            <Button variant="secondary" size="sm" loading={actions.scrub.isPending} onClick={() => actions.scrub.mutate("start")}>
              Start scrub
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}

function SpaceCard({ pool }: { readonly pool: PoolDetail }) {
  const space = pool.space;
  return (
    <Card title="Space">
      {space === null ? (
        <p className="m-0 type-body text-fg-3">Not read yet: the pool has not been seen imported.</p>
      ) : (
        <div className="flex flex-col gap-3">
          {space.sizeBytes > 0 && <QuotaMeter label="Space" usedBytes={space.allocatedBytes} limitBytes={space.sizeBytes} />}
          <DescriptionList
            items={[
              { label: "Used", value: formatSize(space.allocatedBytes) },
              {
                label: "Available",
                value: space.sizeBytes > 0 ? formatSize(Math.max(0, space.sizeBytes - space.allocatedBytes)) : MISSING_VALUE,
              },
              { label: "Seen", value: formatTime(space.at) },
            ]}
          />
        </div>
      )}
    </Card>
  );
}

function DetailsCard({ pool }: { readonly pool: PoolDetail }) {
  return (
    <Card title="Details">
      <DescriptionList
        items={[
          { label: "Name", value: pool.name, mono: true },
          { label: "GUID", value: pool.guid, mono: true },
          { label: "Layout", value: poolLayoutLine(pool) },
          { label: "Created", value: formatTime(pool.createdAt) },
          { label: "Next run", value: <DiskNextRun poolId={pool.id} /> },
        ]}
      />
    </Card>
  );
}

/** `/pools/:poolId`: the Pool's state, disks and errors, scrub, queue, recent runs, space and identity. */
export function PoolOverviewPage() {
  const { pool, actions } = usePool();
  const queueDisk = pool.members.find((member) => member.diskId !== null)?.diskId ?? null;
  return (
    <div className="flex flex-col gap-4">
      <PoolProblem pool={pool} actions={actions} />
      <ActionErrors actions={actions} />
      <div className="grid items-start gap-4 lg:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-4 lg:col-span-2">
          <StatusCard pool={pool} />
          <ScrubCard pool={pool} actions={actions} />
          {queueDisk !== null && <DiskQueueCard diskId={queueDisk} poolId={pool.id} />}
          <DiskRecentRuns poolId={pool.id} />
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <SpaceCard pool={pool} />
          <DetailsCard pool={pool} />
        </div>
      </div>
    </div>
  );
}
