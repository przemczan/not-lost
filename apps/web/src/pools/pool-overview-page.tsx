import type { PoolDetail, PoolMember, PoolScan, PoolStatusMember, PoolStatusView } from "@notlost/contracts";
import {
  Alert,
  Badge,
  Button,
  Card,
  DataTable,
  DescriptionList,
  Icon,
  IconButton,
  Menu,
  ProgressBar,
  QuotaMeter,
  type DataTableColumn,
} from "@notlost/design-system";
import { useId } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { ADD_DISK_PATH, errorMessage, formatSize, ImportAnyway, partitionLabel, WakingPanel } from "../disks/index.ts";
import { diskPath, DiskNextRun, DiskQueueCard, DiskRecentRuns } from "../sync/index.ts";
import { formatTime, MISSING_VALUE } from "../ui/index.ts";
import {
  damagedFilesLine,
  healthStateLabels,
  healthStateTones,
  isPoolImported,
  lastScanLine,
  poolLayoutLine,
  READ_ONLY_REASON,
  scanTitles,
} from "./pool-labels.ts";
import { usePool } from "./pool-layout.tsx";
import { usePoolStatusQuery } from "./pool-queries.ts";
import { ReadOnlyPool, StaleMirrorDisk } from "./read-only-pool.tsx";
import type { PoolActions } from "./use-pool-actions.ts";
import { LostMirrorDisk, lostMemberOf } from "./mirror/lost-mirror-disk.tsx";
import { doneLines, isMirrorDiskDoneState, mirrorDiskPath } from "./mirror/mirror-labels.ts";

/** "Missing" with since when below it, kept narrow so the disks' table fits its card. */
function MissingSince({ since, tone }: { readonly since: string | null; readonly tone: "danger" | "warning" }) {
  return (
    <span className="inline-flex flex-col items-start gap-0.5">
      <Badge tone={tone}>Missing</Badge>
      {since !== null && <span className="type-caption text-fg-3">since {formatTime(since)}</span>}
    </span>
  );
}

/**
 * Why Add a mirror disk and Replace are disabled, or null when they aren't: the Pool asleep or open read-only, a run
 * using it, or a resilver copying onto one of its disks.
 */
function mirrorChangeBlock(pool: PoolDetail, actions: PoolActions): string | null {
  const what = pool.layout === "single" ? "add a mirror disk" : "replace one of its disks";
  if (!isPoolImported(pool.state)) {
    // An incomplete Mirror can't be woken: its alert's Add a new mirror disk is the way on.
    if (pool.problem?.code !== "pool-incomplete") return `Wake the pool first to ${what}.`;
    return lostMemberOf(pool) === null
      ? "Add its other disk first."
      : "If its other disk is lost, use Add a new mirror disk above to replace it.";
  }
  if (actions.readOnly) return `${READ_ONLY_REASON}.`;
  if (actions.runActive) return `Wait for the run to end to ${what}.`;
  if (actions.resilvering) return `Wait for the resilver to end to ${what}.`;
  return null;
}

/** Whether a member is the disk being added or replaced in: on no Disk yet, and resilvering. */
const isNewDisk = (member: PoolStatusMember, resilvering: boolean) =>
  member.diskId === null && member.device !== null && (member.replacing === "new" || resilvering);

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
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" onClick={() => void navigate(ADD_DISK_PATH)}>
                Add disk
              </Button>
              <LostMirrorDisk pool={pool} />
            </div>
          }
        >
          {problem.message}
        </Alert>
      );
    case "stale-mirror-disk":
      // Open read-only, the problem stays: the read-only alert says what it is instead.
      return pool.readOnly === null ? <StaleMirrorDisk pool={pool} problem={problem} /> : null;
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
              <Button variant="secondary" size="sm" loading={actions.waking} onClick={() => actions.wake.mutate()}>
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

/** A failed Wake, Sleep, Export, Close and wake or scrub, with the server's message. */
function ActionErrors({ actions }: { readonly actions: PoolActions }) {
  const failures = [
    { title: "Couldn't wake the pool", write: actions.wake, open: true },
    { title: "Couldn't put the pool to sleep", write: actions.sleepPool.write, open: actions.sleepPool.ask === null },
    { title: "Couldn't export the pool", write: actions.exportPool.write, open: actions.exportPool.ask === null },
    { title: "Couldn't close the pool", write: actions.closeAndWake.write, open: actions.closeAndWake.ask === null },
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

/**
 * A disk's state in the Status card; one the Pool was imported without says since when (devices 0007). While a
 * replace resilvers, the side that leaves is Being replaced and the new one Resilvering; so is a side coming back.
 */
function MemberState({ member, resilvering }: { readonly member: PoolStatusMember; readonly resilvering: boolean }) {
  if (member.replacing === "old") return <Badge tone="warning">Being replaced</Badge>;
  if (member.replacing === "new" || (resilvering && member.device !== null && member.missingSince !== null)) {
    return <Badge tone="info">Resilvering</Badge>;
  }
  if (member.device === null) return <MissingSince since={member.missingSince} tone="danger" />;
  return (
    <span className="inline-flex flex-col items-start gap-0.5">
      <Badge tone={healthStateTones[member.state]}>{healthStateLabels[member.state]}</Badge>
      {member.missingSince !== null && <span className="type-caption text-fg-3">Missing since {formatTime(member.missingSince)}</span>}
    </span>
  );
}

/** Where Replace stands: blocked with the id of the line saying why, or not. */
interface ChangeBlock {
  readonly blocked: boolean;
  readonly reasonId: string;
}

/**
 * Replace on a row of a Mirror: the row's main action when its Disk is missing or has errors, else in its menu. Both
 * go to Replace a mirror disk. While blocked the main button is disabled with why, and the menu, whose only item it
 * is, isn't shown.
 */
function ReplaceAction({
  pool,
  vdevGuid,
  name,
  main,
  block,
}: {
  readonly pool: PoolDetail;
  readonly vdevGuid: string;
  readonly name: string;
  readonly main: boolean;
  readonly block: ChangeBlock;
}) {
  const navigate = useNavigate();
  const replace = () => void navigate(mirrorDiskPath(pool.id, "replace", vdevGuid));
  if (main) {
    return (
      <Button
        variant="secondary"
        size="sm"
        disabled={block.blocked}
        aria-describedby={block.blocked ? block.reasonId : undefined}
        aria-label={`Replace ${name}`}
        onClick={replace}
      >
        Replace
      </Button>
    );
  }
  if (block.blocked) return null;
  return (
    <Menu
      trigger={<IconButton icon={<Icon name="more-horizontal" />} label={`More actions for ${name}`} />}
      items={[{ label: "Replace", onSelect: replace }]}
    />
  );
}

const hasErrors = (member: PoolStatusMember) => member.readErrors + member.writeErrors + member.checksumErrors > 0;

/** A member's Disk; the disk being added or replaced in, on no Disk yet, is the New disk, with its kernel name. */
function MemberDisk({ member, resilvering }: { readonly member: PoolStatusMember; readonly resilvering: boolean }) {
  if (isNewDisk(member, resilvering)) {
    return (
      <span className="inline-flex flex-col items-start gap-0.5">
        <span className="type-label text-fg-1">New disk</span>
        <span className="type-caption text-fg-3">{member.device}</span>
      </span>
    );
  }
  return <DiskName diskId={member.diskId} label={member.diskLabel} fallback={member.device ?? "Unknown disk"} />;
}

function memberColumns(pool: PoolDetail, block: ChangeBlock): DataTableColumn<PoolStatusMember>[] {
  const stored = (member: PoolStatusMember) => pool.members.find((item) => item.diskId !== null && item.diskId === member.diskId);
  const resilvering = pool.scan?.kind === "resilver";
  return [
    {
      key: "disk",
      header: "Disk",
      render: (member) => <MemberDisk member={member} resilvering={resilvering} />,
    },
    { key: "place", header: "Partition", render: (member) => placeOf(stored(member)) },
    {
      key: "state",
      header: "State",
      wrap: true,
      render: (member) => <MemberState member={member} resilvering={resilvering} />,
    },
    { key: "read", header: "Read", align: "right", mono: true, render: (member) => member.readErrors },
    { key: "write", header: "Write", align: "right", mono: true, render: (member) => member.writeErrors },
    { key: "checksum", header: "Checksum", align: "right", mono: true, render: (member) => member.checksumErrors },
    ...(pool.layout === "mirror"
      ? [
          {
            key: "actions",
            header: "",
            align: "right",
            render: (member: PoolStatusMember) =>
              member.replacing === null && (
                <ReplaceAction
                  pool={pool}
                  vdevGuid={member.vdevGuid}
                  name={member.diskLabel ?? member.device ?? "this disk"}
                  main={member.device === null || member.missingSince !== null || hasErrors(member)}
                  block={block}
                />
              ),
          } satisfies DataTableColumn<PoolStatusMember>,
        ]
      : []),
  ];
}

function storedColumns(pool: PoolDetail, block: ChangeBlock): DataTableColumn<PoolMember>[] {
  const columns: DataTableColumn<PoolMember>[] = [
    {
      key: "disk",
      header: "Disk",
      render: (member) => <DiskName diskId={member.diskId} label={member.diskLabel} fallback="A disk not added yet" />,
    },
    { key: "place", header: "Partition", render: (member) => placeOf(member) },
    // Only when a disk is missing: an empty column says nothing.
    ...(pool.members.some((member) => member.missingSince !== null)
      ? [
          {
            key: "missing",
            header: "Missing",
            wrap: true,
            render: (member: PoolMember) =>
              member.missingSince === null ? null : <MissingSince since={member.missingSince} tone="warning" />,
          } satisfies DataTableColumn<PoolMember>,
        ]
      : []),
  ];
  if (pool.layout !== "mirror") return columns;
  return [
    ...columns,
    {
      key: "actions",
      header: "",
      align: "right",
      render: (member) =>
        member.vdevGuid !== null && (
          <ReplaceAction
            pool={pool}
            vdevGuid={member.vdevGuid}
            name={member.diskLabel ?? "this disk"}
            main={member.missingSince !== null}
            block={block}
          />
        ),
    },
  ];
}

function ImportedStatus({
  pool,
  status,
  block,
}: {
  readonly pool: PoolDetail;
  readonly status: PoolStatusView;
  readonly block: ChangeBlock;
}) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={healthStateTones[status.state]} dot>
          {healthStateLabels[status.state]}
        </Badge>
        <span className="type-caption text-fg-3">Read {formatTime(status.readAt)}</span>
      </div>
      <DataTable
        columns={memberColumns(pool, block)}
        rows={[...status.members]}
        rowKey="vdevGuid"
        density="compact"
        caption="The pool's disks"
      />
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

/** Add a mirror disk, in the Status card's header of a Single Pool; disabled with why while blocked. */
function AddMirrorDisk({ pool, block }: { readonly pool: PoolDetail; readonly block: ChangeBlock }) {
  const navigate = useNavigate();
  return (
    <Button
      variant="secondary"
      size="sm"
      disabled={block.blocked}
      aria-describedby={block.blocked ? block.reasonId : undefined}
      onClick={() => void navigate(mirrorDiskPath(pool.id, "add"))}
    >
      Add a mirror disk
    </Button>
  );
}

function StatusCard({ pool, actions }: { readonly pool: PoolDetail; readonly actions: PoolActions }) {
  const query = usePoolStatusQuery(pool);
  const reasonId = useId();
  const status = query.data?.status ?? null;
  const imported = isPoolImported(pool.state);
  const offers = pool.layout === "single" || pool.members.some((member) => member.vdevGuid !== null);
  const reason = mirrorChangeBlock(pool, actions);
  const block: ChangeBlock = { blocked: reason !== null, reasonId };
  return (
    <Card title="Status" actions={pool.layout === "single" ? <AddMirrorDisk pool={pool} block={block} /> : undefined}>
      {reason !== null && offers && (
        <p id={reasonId} className="m-0 mb-3 type-caption text-fg-3">
          {reason}
        </p>
      )}
      {imported && status !== null ? (
        <ImportedStatus pool={pool} status={status} block={block} />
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
            columns={storedColumns(pool, block)}
            rows={[...pool.members]}
            rowKey={(member) => member.vdevGuid ?? member.diskId ?? member.partitionUuid ?? "member"}
            density="compact"
            caption="The pool's disks"
          />
          <p className="m-0 type-body text-fg-3">
            {/* An incomplete Mirror can't be woken: the line above says what to do instead. */}
            {pool.problem?.code === "pool-incomplete"
              ? "Its status is read once both its disks are in the pool."
              : "Wake the pool to read its status."}
          </p>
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
          {/* Nothing is written to a Pool open read-only, not even a scrub's repairs. */}
          {!actions.readOnly && (
            <div>
              <Button variant="secondary" size="sm" loading={actions.scrub.isPending} onClick={() => actions.scrub.mutate("start")}>
                Start scrub
              </Button>
            </div>
          )}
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

/** What Add a mirror disk or Replace did, passed by its page on Done; dismissed, it is gone from the history entry. */
function MirrorDiskDoneAlert() {
  const location = useLocation();
  const navigate = useNavigate();
  const state: unknown = location.state;
  if (!isMirrorDiskDoneState(state)) return null;
  const { title, lines } = doneLines(state.mirrorDiskDone);
  return (
    <Alert tone="success" title={title} onClose={() => void navigate(location.pathname, { replace: true, state: null })}>
      {lines.map((line) => (
        <span key={line} className="block">
          {line}
        </span>
      ))}
    </Alert>
  );
}

/** `/pools/:poolId`: the Pool's state, disks and errors, scrub, queue, recent runs, space and identity. */
export function PoolOverviewPage() {
  const { pool, actions } = usePool();
  const queueDisk = pool.members.find((member) => member.diskId !== null)?.diskId ?? null;
  return (
    <div className="flex flex-col gap-4">
      <MirrorDiskDoneAlert />
      {pool.readOnly !== null && <ReadOnlyPool pool={pool} readOnly={pool.readOnly} actions={actions} />}
      <PoolProblem pool={pool} actions={actions} />
      <ActionErrors actions={actions} />
      {actions.wakingProgress !== null && (
        <Card title="Waking">
          <WakingPanel progress={actions.wakingProgress} />
        </Card>
      )}
      <div className="grid items-start gap-4 lg:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-4 lg:col-span-2">
          <StatusCard pool={pool} actions={actions} />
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
