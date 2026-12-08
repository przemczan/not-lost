import type { DiskDetail, PoolSummary } from "@notlost/contracts";
import {
  Alert,
  Button,
  Card,
  DataTable,
  DescriptionList,
  ProgressBar,
  QuotaMeter,
  RadioGroup,
  type DataTableColumn,
  type DescriptionItem,
} from "@notlost/design-system";
import type { UseMutationResult } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Link } from "react-router";
import { poolLayoutLine, poolPath, poolStateBadge, PoolStateBadge } from "../pools/index.ts";
import { DiskNextRun, DiskQueueCard, DiskRecentRuns } from "../sync/index.ts";
import { formatTime, MISSING_VALUE } from "../ui/index.ts";
import { AskDialog } from "./ask-dialog.tsx";
import { leaseLabel, leaseUntil, sleepStepLabels, sleepSteps, wakeStepLabels, wakeSteps } from "./disk-labels.ts";
import { DiskHealthSection } from "./disk-health.tsx";
import { diskUrl } from "./disk-queries.ts";
import { useDisk } from "./disk-layout.tsx";
import { DiskStateBadge } from "./disk-state-badge.tsx";
import { formatSize } from "./format-bytes.ts";
import { StepList } from "./step-list.tsx";
import { errorMessage, useAskingWrite, useDiskWrite, type WriteAsk } from "./use-disk-action.ts";
import { useNow } from "./use-now.ts";

function WakingPanel({ disk }: { readonly disk: DiskDetail }) {
  const progress = disk.state.progress;
  const now = useNow(progress?.kind === "waking");
  if (progress?.kind !== "waking") return null;
  const elapsed = Math.min(Math.max(0, now - Date.parse(progress.startedAt)), progress.limitMs);
  const text = `${Math.floor(elapsed / 1000)} s of ${Math.round(progress.limitMs / 1000)} s`;
  return (
    <div className="flex flex-col gap-3">
      <ProgressBar label="Waking the disk" valueText={text} />
      {/* The bar's valueText already says it to screen readers. */}
      <p className="m-0 type-body-sm text-fg-3" aria-hidden="true">
        {text}
      </p>
      <StepList label="Waking the disk" steps={wakeSteps.map((key) => ({ key, label: wakeStepLabels[key] }))} current={progress.step} />
    </div>
  );
}

function SleepingPanel({ disk }: { readonly disk: DiskDetail }) {
  const progress = disk.state.progress;
  if (progress?.kind !== "going-to-sleep") return null;
  return (
    <StepList label="Going to sleep" steps={sleepSteps.map((key) => ({ key, label: sleepStepLabels[key] }))} current={progress.step} />
  );
}

function WhichDisk({ disk }: { readonly disk: DiskDetail }) {
  const [busId, setBusId] = useState<string | null>(null);
  const confirm = useDiskWrite((id: string) => ({ url: diskUrl(disk.id, "/confirm-port"), body: { busId: id } }));
  return (
    <Alert tone="warning" title="Which disk is it?">
      <div className="flex flex-col gap-3">
        <span>More than one disk fits {disk.label}. Pick the one it is, by its USB port.</span>
        <RadioGroup
          label="Disks with no serial"
          name="candidate"
          options={disk.state.candidates.map((candidate) => ({
            value: candidate.busId,
            label: `Port ${candidate.busId}`,
            description: [candidate.model ?? MISSING_VALUE, formatSize(candidate.sizeBytes)].join(" · "),
          }))}
          value={busId ?? ""}
          onChange={setBusId}
        />
        <div>
          <Button size="sm" disabled={busId === null} loading={confirm.isPending} onClick={() => busId !== null && confirm.mutate(busId)}>
            Confirm
          </Button>
        </div>
        {confirm.isError && <span>{errorMessage(confirm.error)}</span>}
      </div>
    </Alert>
  );
}

/** The one Wake disk action of the page: the Power card and the "Disk not ready" alert share its busy state and its error. */
type WakeAction = UseMutationResult<void, Error, void>;

/** The Disk's own problem; one of its Pools' problems shows as that Pool's alert instead, and is resolved on the Pool. */
function diskOwnProblem(disk: DiskDetail): DiskDetail["state"]["problem"] {
  const problem = disk.state.problem;
  if (problem === null) return null;
  const ofAPool = disk.pools.some((pool) => pool.problem?.code === problem.code && pool.problem.message === problem.message);
  return ofAPool ? null : problem;
}

function Problem({ disk, wake }: { readonly disk: DiskDetail; readonly wake: WakeAction }) {
  const problem = diskOwnProblem(disk);
  if (problem === null) return null;
  const retry = (
    <Button variant="secondary" size="sm" loading={wake.isPending} onClick={() => wake.mutate()}>
      Wake disk
    </Button>
  );
  switch (problem.code) {
    case "not-ready":
      return (
        <Alert tone="warning" title="Disk not ready" action={retry}>
          {problem.message}
        </Alert>
      );
    case "not-found":
      return (
        <Alert tone="danger" title="Disk not found (unplugged)">
          {problem.message}
        </Alert>
      );
    case "which-disk":
      return <WhichDisk disk={disk} />;
    case "may-be-spinning":
      return (
        <Alert tone="warning" title="The disk may still be spinning">
          {problem.message} If this keeps happening, turn off "Spin the disk down when it sleeps" in the disk's settings.
        </Alert>
      );
    default:
      return (
        <Alert tone="danger" title={problem.code === "helper-unavailable" ? "The helper is not available" : "Something went wrong"}>
          {problem.message}
        </Alert>
      );
  }
}

/** One warning per Pool with a problem, naming it, with Open pool: the problem itself is resolved on the Pool. */
function PoolProblems({ disk }: { readonly disk: DiskDetail }) {
  return disk.pools.map((pool) =>
    pool.problem === null ? null : (
      <Alert
        key={pool.id}
        tone="warning"
        title={`${pool.name}: ${poolStateBadge(pool).label}`}
        action={
          <Link to={poolPath(pool.id)} className="type-label text-fg-1 underline">
            Open pool
          </Link>
        }
      >
        {pool.problem.message}
      </Alert>
    ),
  );
}

function PowerCard({ disk, wake }: { readonly disk: DiskDetail; readonly wake: WakeAction }) {
  const { state } = disk;
  const sleepReasonId = useId();
  const runLease = state.leases.some((lease) => lease.kind === "run");
  const known: WriteAsk[] = [];
  if (state.leases.some((lease) => lease.kind === "browse")) known.push("browse-open");
  if (disk.pools.some((pool) => pool.scan?.kind === "scrub")) known.push("scrub-running");
  const resilvering = disk.pools.find((pool) => pool.scan?.kind === "resilver");
  const sleep = useAskingWrite((flags) => ({ url: diskUrl(disk.id, "/sleep"), body: flags }), known);
  const busy = state.power === "waking" || state.power === "going-to-sleep" || state.power === "not-found";
  const canSleep = state.power === "awake" && !runLease && resilvering === undefined;
  const sleepReason = runLease
    ? "A run is queued or running, so the disk can't sleep."
    : resilvering === undefined
      ? null
      : `${resilvering.name} is resilvering, so the disk can't sleep until it ends.`;

  return (
    <Card title="Power">
      <div className="flex flex-col gap-4">
        <DiskStateBadge state={state} />
        <WakingPanel disk={disk} />
        <SleepingPanel disk={disk} />
        <div>
          <h3 className="m-0 mb-1.5 type-label text-fg-1">What keeps it awake</h3>
          {state.leases.length === 0 ? (
            <p className="m-0 type-body-sm text-fg-3">Nothing: the disk sleeps as its sleep setting says.</p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {state.leases.map((lease) => (
                <li key={lease.id} className="type-body text-fg-2">
                  {leaseLabel(lease)} {leaseUntil(lease, formatTime)}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" disabled={busy} loading={wake.isPending} onClick={() => wake.mutate()}>
            Wake disk
          </Button>
          <Button
            variant="secondary"
            disabled={!canSleep}
            loading={sleep.write.isPending && sleep.ask === null}
            onClick={sleep.start}
            aria-describedby={sleepReason === null ? undefined : sleepReasonId}
          >
            Sleep disk
          </Button>
        </div>
        {sleepReason !== null && (
          <p id={sleepReasonId} className="m-0 type-body-sm text-fg-3">
            {sleepReason}
          </p>
        )}
        {wake.isError && (
          <Alert tone="danger" title="Couldn't wake the disk">
            {errorMessage(wake.error)}
          </Alert>
        )}
        {sleep.write.isError && sleep.ask === null && (
          <Alert tone="danger" title="Couldn't put the disk to sleep">
            {errorMessage(sleep.write.error)}
          </Alert>
        )}
      </div>
      <AskDialog action={sleep} verb="sleep" outcome="puts the disk to sleep" whose="this disk's" />
    </Card>
  );
}

const poolColumns: DataTableColumn<PoolSummary>[] = [
  {
    key: "pool",
    header: "Pool",
    render: (pool) => (
      <Link to={poolPath(pool.id)} className="type-mono text-fg-1 hover:underline">
        {pool.name}
      </Link>
    ),
  },
  { key: "layout", header: "Layout", render: (pool) => poolLayoutLine(pool) },
  { key: "state", header: "State", render: (pool) => <PoolStateBadge pool={pool} /> },
  {
    key: "space",
    header: "Space",
    render: (pool) =>
      pool.space === null || pool.space.sizeBytes <= 0 ? (
        MISSING_VALUE
      ) : (
        <QuotaMeter label={`Space of ${pool.name}`} usedBytes={pool.space.allocatedBytes} limitBytes={pool.space.sizeBytes} />
      ),
  },
  {
    key: "open",
    header: <span className="sr-only">Open</span>,
    align: "right",
    render: (pool) => (
      <Link to={poolPath(pool.id)} aria-label={`Open pool ${pool.name}`} className="type-label text-fg-1 underline">
        Open pool
      </Link>
    ),
  },
];

/** The Pools on the Disk, each with Open pool. */
function PoolsCard({ disk }: { readonly disk: DiskDetail }) {
  return (
    <Card title="Pools" padding={disk.pools.length > 0 ? "none" : "md"}>
      {disk.pools.length === 0 ? (
        <p className="m-0 type-body text-fg-3">No pool on this disk.</p>
      ) : (
        <DataTable columns={poolColumns} rows={[...disk.pools]} rowKey="id" density="compact" caption="Pools on this disk" />
      )}
    </Card>
  );
}

function SpaceAndHealthCard({ disk }: { readonly disk: DiskDetail }) {
  const space = disk.state.space;
  return (
    <Card title="Space & health">
      <div className="flex flex-col gap-4">
        {space === null || space.sizeBytes <= 0 ? (
          <p className="m-0 type-body text-fg-3">
            {space === null ? "Not read yet: the pool has not been seen." : `${formatSize(space.allocatedBytes)} used`}
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            <QuotaMeter label="Space" usedBytes={space.allocatedBytes} limitBytes={space.sizeBytes} />
            <p className="m-0 type-caption text-fg-3">Seen {formatTime(space.at)}</p>
          </div>
        )}
        <div className="border-t border-solid border-border-subtle pt-4">
          <DiskHealthSection health={disk.state.health} diskLabel={disk.label} asleep={disk.state.power === "asleep"} />
        </div>
      </div>
    </Card>
  );
}

function DetailsCard({ disk }: { readonly disk: DiskDetail }) {
  const items: DescriptionItem[] = [
    { label: "Fingerprint", value: disk.fingerprint, mono: true },
    { label: "USB port", value: disk.usbPort, mono: true },
    { label: "Sleep setting", value: disk.sleepWhenIdle ? "Sleeps when the queue is empty" : "Stays awake" },
    { label: "Last woken", value: formatTime(disk.lastWokenAt) },
    { label: "Next run", value: <DiskNextRun diskId={disk.id} /> },
  ];
  return (
    <Card title="Details">
      <DescriptionList items={items} />
    </Card>
  );
}

/** `/disks/:diskId`: the disk's power, what keeps it awake, its queue, space, health and identity. */
export function DiskOverviewPage() {
  const disk = useDisk();
  const wake = useDiskWrite(() => ({ url: diskUrl(disk.id, "/wake") }));
  return (
    <div className="flex flex-col gap-4">
      <Problem disk={disk} wake={wake} />
      <PoolProblems disk={disk} />
      <div className="grid gap-4 md:grid-cols-2">
        <PowerCard disk={disk} wake={wake} />
        <DiskQueueCard diskId={disk.id} />
        <PoolsCard disk={disk} />
        <SpaceAndHealthCard disk={disk} />
        <DiskRecentRuns diskId={disk.id} />
        <DetailsCard disk={disk} />
      </div>
    </div>
  );
}
