import type { DiskDetail, DiskProblem } from "@notlost/contracts";
import {
  Alert,
  Button,
  Card,
  Checkbox,
  DescriptionList,
  Dialog,
  ProgressBar,
  QuotaMeter,
  RadioGroup,
  type DescriptionItem,
} from "@notlost/design-system";
import type { UseMutationResult } from "@tanstack/react-query";
import { useId, useState } from "react";
import { RetentionLink } from "../snapshots/index.ts";
import { DiskNextRun, DiskQueueCard, DiskRecentRuns } from "../sync/index.ts";
import { formatTime, MISSING_VALUE } from "../ui/index.ts";
import { leaseLabels, leaseUntil, sleepStepLabels, sleepSteps, wakeStepLabels, wakeSteps } from "./disk-labels.ts";
import { DiskHealthSection } from "./disk-health.tsx";
import { diskPoolId, diskUrl, poolUrl } from "./disk-queries.ts";
import { useDisk } from "./disk-layout.tsx";
import { DiskStateBadge } from "./disk-state-badge.tsx";
import { formatSize } from "./format-bytes.ts";
import { StepList } from "./step-list.tsx";
import { errorCode, errorMessage, useDiskWrite } from "./use-disk-action.ts";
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

function ImportAnyway({ disk, problem }: { readonly disk: DiskDetail; readonly problem: DiskProblem }) {
  const [open, setOpen] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const importAnyway = useDiskWrite(() => ({ url: poolUrl(diskPoolId(disk) ?? "", "/import-anyway"), body: { confirmed: true } }));
  const close = () => {
    setOpen(false);
    setConfirmed(false);
    importAnyway.reset();
  };
  return (
    <>
      <Alert
        tone="danger"
        title="Pool in use by another system"
        action={
          <Button variant="danger" size="sm" onClick={() => setOpen(true)}>
            Import anyway
          </Button>
        }
      >
        {problem.message}
      </Alert>
      <Dialog
        open={open}
        tone="danger"
        title="Import the pool anyway?"
        description="Importing a pool another system is using can corrupt it. This action goes to the audit log."
        onClose={close}
        actions={
          <>
            <Button variant="secondary" onClick={close}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={!confirmed}
              loading={importAnyway.isPending}
              onClick={() => importAnyway.mutate(undefined, { onSuccess: close })}
            >
              Import anyway
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Checkbox label="No other system is using this pool" checked={confirmed} onChange={setConfirmed} />
          {importAnyway.isError && (
            <Alert tone="danger" title="Couldn't import the pool">
              {errorMessage(importAnyway.error)}
            </Alert>
          )}
        </div>
      </Dialog>
    </>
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

function Problem({ disk, wake }: { readonly disk: DiskDetail; readonly wake: WakeAction }) {
  const problem = disk.state.problem;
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
    case "pool-in-use-elsewhere":
      return <ImportAnyway disk={disk} problem={problem} />;
    case "export-failed":
      return (
        <Alert tone="warning" title="Export failed">
          The disk stays awake. {problem.message}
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
    case "locked":
      return (
        <Alert tone="info" title="This disk is encrypted">
          The pool is locked. NotLost v1 doesn't unlock encrypted disks. {problem.message}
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

function PowerCard({ disk, wake }: { readonly disk: DiskDetail; readonly wake: WakeAction }) {
  const { state } = disk;
  const [confirmEnd, setConfirmEnd] = useState(false);
  const sleepReasonId = useId();
  const sleep = useDiskWrite((endBrowsing: boolean) => ({
    url: diskUrl(disk.id, "/sleep"),
    body: endBrowsing ? { endBrowsing: true } : {},
  }));
  const runLease = state.leases.some((lease) => lease.kind === "run");
  const browsing = state.leases.some((lease) => lease.kind === "browse");
  const busy = state.power === "waking" || state.power === "going-to-sleep" || state.power === "not-found";
  const canSleep = state.power === "awake" && !runLease;

  const onSleep = () => {
    if (browsing) setConfirmEnd(true);
    else
      sleep.mutate(false, {
        onError: (error) => {
          if (errorCode(error) !== "browse-open") return;
          // The confirm takes over: the refusal is its question, not a failure to show once it is cancelled.
          sleep.reset();
          setConfirmEnd(true);
        },
      });
  };
  const endBrowsing = () => sleep.mutate(true, { onSettled: () => setConfirmEnd(false) });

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
                  {leaseLabels[lease.kind]} {leaseUntil(lease, formatTime)}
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
            loading={sleep.isPending && !confirmEnd}
            onClick={onSleep}
            aria-describedby={runLease ? sleepReasonId : undefined}
          >
            Sleep disk
          </Button>
        </div>
        {runLease && (
          <p id={sleepReasonId} className="m-0 type-body-sm text-fg-3">
            A run is queued or running, so the disk can't sleep.
          </p>
        )}
        {wake.isError && (
          <Alert tone="danger" title="Couldn't wake the disk">
            {errorMessage(wake.error)}
          </Alert>
        )}
        {sleep.isError && !confirmEnd && (
          <Alert tone="danger" title="Couldn't put the disk to sleep">
            {errorMessage(sleep.error)}
          </Alert>
        )}
      </div>
      <Dialog
        open={confirmEnd}
        title="End browsing and sleep?"
        description="Someone is browsing this disk's files. Ending the session closes it and puts the disk to sleep."
        onClose={() => setConfirmEnd(false)}
        actions={
          <>
            <Button variant="secondary" onClick={() => setConfirmEnd(false)}>
              Cancel
            </Button>
            <Button loading={sleep.isPending} onClick={endBrowsing}>
              End browsing and sleep
            </Button>
          </>
        }
      />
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
    { label: "Pool", value: disk.poolName ?? MISSING_VALUE, mono: true },
    { label: "GUID", value: disk.poolGuid ?? MISSING_VALUE, mono: true },
    { label: "Fingerprint", value: disk.fingerprint, mono: true },
    { label: "USB port", value: disk.usbPort, mono: true },
    { label: "Sleep setting", value: disk.sleepWhenIdle ? "Sleeps when the queue is empty" : "Stays awake" },
    {
      label: "Retention",
      value: <RetentionLink diskId={disk.id} poolId={diskPoolId(disk)} />,
    },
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
      <div className="grid gap-4 md:grid-cols-2">
        <PowerCard disk={disk} wake={wake} />
        <DiskQueueCard diskId={disk.id} />
        <SpaceAndHealthCard disk={disk} />
        <DiskRecentRuns diskId={disk.id} />
        <DetailsCard disk={disk} />
      </div>
    </div>
  );
}
