import type { DiskPreparation, MirrorDiskChange, MirrorDiskMode, MirrorDiskStep, PoolDetail } from "@notlost/contracts";
import { Alert, Button, Card, DescriptionList, Dialog, PageHeader, Timeline, useToast, type TimelineItem } from "@notlost/design-system";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type * as React from "react";
import { useBlocker, useNavigate, useParams, useSearchParams } from "react-router";
import { MirrorDiskReplaceBody, renderConfirmationPreview, TypedConfirmationDialog } from "../../confirmations/index.ts";
import { errorCode, formatSize, poolUrl, useDiskWrite } from "../../disks/index.ts";
import {
  AddStep,
  type BackOut,
  diskLine,
  diskName,
  PickStep,
  stepActivity,
  StepCard,
  type StepPlace,
  WipeStep,
  wipedLine,
  Working,
} from "../../disks/prepare/index.ts";
import { usePageBreadcrumbs } from "../../frame/index.ts";
import { PageError, PageLoading } from "../../ui/index.ts";
import { isPoolImported, poolPath } from "../pool-labels.ts";
import { usePoolQuery } from "../pool-queries.ts";
import {
  blockText,
  mirrorErrorText,
  mirrorStepLabel,
  mirrorSteps,
  mirrorTitles,
  sideLabel,
  tooSmallLine,
  type MirrorDiskDone,
  type MirrorDiskDoneState,
} from "./mirror-labels.ts";
import {
  useAddMirrorDisk,
  useAttachMirrorDisk,
  useLeaveMirrorDisk,
  useMirrorDiskQuery,
  useReplaceMirrorDisk,
  useStartMirrorDisk,
  useWipeMirrorDisk,
  type MirrorDiskFlow,
} from "./mirror-queries.ts";

const placeOf = (step: MirrorDiskStep, mode: MirrorDiskMode): StepPlace => ({
  title: mirrorStepLabel(step, mode),
  number: mirrorSteps.indexOf(step) + 1,
  count: mirrorSteps.length,
});

/** The page around every step, as Prepare's: the header, the step's card on the left, the steps as a Timeline on the right. */
function MirrorFrame({
  mode,
  description,
  timeline,
  children,
}: {
  readonly mode: MirrorDiskMode;
  readonly description?: React.ReactNode;
  readonly timeline: TimelineItem[];
  readonly children: React.ReactNode;
}) {
  return (
    <>
      <PageHeader title={mirrorTitles[mode]} {...(description === undefined ? {} : { description })} />
      <div className="grid items-start gap-4 lg:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-4 lg:col-span-2">{children}</div>
        <Card title="Steps">
          <nav aria-label="Steps">
            <Timeline items={timeline} />
          </nav>
        </Card>
      </div>
    </>
  );
}

interface TimelineState {
  readonly mode: MirrorDiskMode;
  readonly current: MirrorDiskStep;
  readonly failed: MirrorDiskStep | null;
  readonly done: boolean;
  readonly doneText: Partial<Record<MirrorDiskStep, string>>;
}

/** The steps as a Timeline, toned as Prepare's: done ones success with what they did, the current one accent (danger once failed). */
function timelineOf({ mode, current, failed, done, doneText }: TimelineState): TimelineItem[] {
  const at = mirrorSteps.indexOf(current);
  return mirrorSteps.map((step, index) => {
    const title = mirrorStepLabel(step, mode);
    if (done || index < at) return { id: step, title, description: doneText[step], tone: "success", icon: "circle-check" };
    if (index === at) {
      return failed === step
        ? { id: step, title, description: "Failed", tone: "danger", icon: "circle-alert" }
        : { id: step, title, description: "Now", tone: "accent", icon: "circle-dot" };
    }
    return { id: step, title, tone: "neutral", icon: "circle-dot" };
  });
}

function doneTextOf(change: MirrorDiskChange): Partial<Record<MirrorDiskStep, string>> {
  const preparation = change.preparation;
  const addition = preparation?.addition ?? null;
  return {
    ...(preparation?.disk == null ? (change.busId === null ? {} : { pick: change.busId }) : { pick: diskLine(preparation.disk) }),
    wipe: wipedLine(preparation?.wiped ?? null),
    attach:
      change.mode === "add"
        ? `Mirrored with ${sideLabel(change.staying)}`
        : `In place of ${change.leaving === null ? "the missing disk" : sideLabel(change.leaving)}`,
    ...(addition?.status === "added" ? { add: `Added as ${addition.label}` } : {}),
  };
}

/** "To `tank` · WD Elements 25A3 · 4.0 TB", or "Backup B in `tank` · …" for a Replace. */
function Description({ change, preparation }: { readonly change: MirrorDiskChange; readonly preparation: DiskPreparation | null }) {
  const pool = <span className="font-mono">{change.poolName}</span>;
  const disk = preparation?.disk == null ? null : ` · ${diskLine(preparation.disk)}`;
  return (
    <span>
      {change.mode === "add" ? (
        <>To {pool}</>
      ) : (
        <>
          {change.leaving === null ? "The missing disk" : sideLabel(change.leaving)} in {pool}
        </>
      )}
      {disk}
    </span>
  );
}

/** Why the flow can't go on now, with Wake pool when the Pool sleeps. */
function BlockedCard({
  place,
  block,
  mode,
  pool,
  backOut,
}: {
  readonly place: StepPlace;
  readonly block: NonNullable<MirrorDiskChange["blocked"]>;
  readonly mode: MirrorDiskMode;
  readonly pool: PoolDetail | undefined;
  readonly backOut: BackOut;
}) {
  const wake = useDiskWrite(() => ({ url: poolUrl(pool?.id ?? "", "/wake") }));
  const { title, text } = blockText(block, mode);
  const waking = wake.isPending || (wake.isSuccess && pool !== undefined && !isPoolImported(pool.state));
  return (
    <StepCard step={place} backOut={backOut}>
      <Alert
        tone="warning"
        title={title}
        action={
          block === "asleep" && pool !== undefined ? (
            <Button variant="secondary" size="sm" loading={waking} onClick={() => wake.mutate()}>
              Wake pool
            </Button>
          ) : null
        }
      >
        {text}
      </Alert>
      {wake.isError && (
        <Alert tone="danger" title="Couldn't wake the pool">
          {mirrorErrorText(wake.error, mode)}
        </Alert>
      )}
    </StepCard>
  );
}

/** Wipe, as Prepare's, through the typed confirmation of `disk.wipe`. */
function WipeCard({
  flow,
  busId,
  preparation,
  backOut,
}: {
  readonly flow: MirrorDiskFlow;
  readonly busId: string;
  readonly preparation: DiskPreparation;
  readonly backOut: BackOut;
}) {
  const toast = useToast();
  const wipe = useWipeMirrorDisk(flow, busId);
  const [open, setOpen] = useState(false);
  const activity = stepActivity(preparation, "wipe", wipe);
  const name = diskName({ model: preparation.disk?.model ?? null, product: preparation.disk?.product ?? busId });
  return (
    <>
      <WipeStep
        place={placeOf("wipe", flow.mode)}
        preparation={preparation}
        onWipe={() => setOpen(true)}
        running={activity.running}
        failure={activity.failure}
        backOut={backOut}
      />
      {open && (
        <TypedConfirmationDialog
          request={{ operation: "disk.wipe", target: busId }}
          title={`Wipe ${name}?`}
          description="Its partition table and every signature are removed, so the data on it can't be used. The data is removed, not destroyed beyond recovery: it isn't a secure erase. This can't be undone."
          action="Wipe disk"
          busyAction="Wiping…"
          noun="wipe"
          onConfirm={async (confirmation) => {
            await wipe.mutateAsync({ confirmation });
          }}
          onDone={() => {
            setOpen(false);
            toast.show({ tone: "success", title: `${name} wiped` });
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

/** Attach (add) or Replace (replace): the Pool, the side that stays, the side that leaves, and the new disk as a Whole disk. */
function AttachCard({
  flow,
  change,
  busId,
  backOut,
  onAttached,
}: {
  readonly flow: MirrorDiskFlow;
  readonly change: MirrorDiskChange;
  readonly busId: string;
  readonly backOut: BackOut;
  readonly onAttached: () => void;
}) {
  const toast = useToast();
  const attach = useAttachMirrorDisk(flow);
  const replace = useReplaceMirrorDisk(flow);
  const [open, setOpen] = useState(false);
  const { mode, leaving, staying } = change;
  const disk = change.preparation?.disk ?? null;
  const newDisk = disk === null ? busId : `${diskLine(disk)} · Whole disk`;
  const running = attach.isPending || change.activity?.status === "running";
  const failed = change.activity?.status === "failed" && !running ? (change.activity.message ?? "The host gave no reason.") : null;
  const refused = attach.isError && failed === null ? mirrorErrorText(attach.error, mode) : null;
  const leavingName = leaving === null ? "the missing disk" : sideLabel(leaving);

  const go = () => {
    if (mode === "add") attach.mutate({ busId }, { onSuccess: onAttached });
    else setOpen(true);
  };

  return (
    <StepCard
      step={placeOf("attach", mode)}
      backOut={backOut}
      actions={
        <Button variant={mode === "add" ? "primary" : "danger"} loading={running} onClick={go}>
          {mode === "add" ? "Attach" : "Replace…"}
        </Button>
      }
    >
      <DescriptionList
        items={[
          { label: "Pool", value: change.poolName, mono: true },
          {
            label: "Stays",
            value: staying.sizeBytes === null ? sideLabel(staying) : `${sideLabel(staying)} · ${formatSize(staying.sizeBytes)}`,
          },
          ...(leaving === null
            ? []
            : [
                { label: "Leaves", value: leaving.missing ? `${sideLabel(leaving)} · Missing` : sideLabel(leaving) },
                { label: "Vdev GUID", value: leaving.vdevGuid, mono: true },
              ]),
          { label: "New disk", value: newDisk },
        ]}
      />
      <Alert tone="info">
        {mode === "add"
          ? "ZFS copies the pool onto the new disk. The pool stays usable while it copies, and stays awake until the copy ends."
          : `ZFS copies the pool onto the new disk, then ${leavingName} leaves the pool. The pool stays awake until the copy ends.`}
      </Alert>
      {running && <Working label={mode === "add" ? "Attaching the disk…" : "Replacing the disk…"} lines={[]} />}
      {failed !== null && (
        <Alert
          tone="danger"
          title={mode === "add" ? "Attach failed" : "Replace failed"}
          action={
            <Button variant="secondary" size="sm" onClick={go}>
              Try again
            </Button>
          }
        >
          <span className="block font-mono">{failed}</span>
        </Alert>
      )}
      {refused !== null && (
        <Alert tone="danger" title="Couldn't attach the disk">
          {refused}
        </Alert>
      )}
      {open && leaving !== null && (
        <TypedConfirmationDialog
          request={{ operation: "pool.replaceMirrorDisk", target: change.poolName, member: leaving.vdevGuid, busId }}
          title={
            <>
              Replace {sideLabel(leaving)} in <span className="font-mono">{change.poolName}</span>?
            </>
          }
          description={`Anything on the new disk is lost. ZFS copies the pool onto it, then ${leavingName} leaves the pool. This can't be undone.`}
          action="Replace disk"
          busyAction="Replacing…"
          noun="replace"
          renderPreview={(preview) =>
            preview.operation === "pool.replaceMirrorDisk" ? (
              <MirrorDiskReplaceBody preview={preview} leavingLabel={leaving.diskLabel} />
            ) : (
              renderConfirmationPreview(preview)
            )
          }
          errorText={(error) => mirrorErrorText(error, mode)}
          onConfirm={async (confirmation) => {
            await replace.mutateAsync({ busId, member: leaving.vdevGuid, confirmation });
          }}
          onDone={() => {
            setOpen(false);
            toast.show({ tone: "success", title: `Replacing ${sideLabel(leaving)}` });
            onAttached();
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </StepCard>
  );
}

/** Add disk, as Prepare's: the new disk's Label, then Add disk; once added, Done goes to the Pool. */
function AddCard({
  flow,
  change,
  busId,
  preparation,
  backOut,
  onDone,
}: {
  readonly flow: MirrorDiskFlow;
  readonly change: MirrorDiskChange;
  readonly busId: string;
  readonly preparation: DiskPreparation;
  readonly backOut: BackOut;
  readonly onDone: () => void;
}) {
  const add = useAddMirrorDisk(flow, busId);
  return (
    <AddStep
      place={placeOf("add", flow.mode)}
      preparation={preparation}
      backOut={backOut}
      add={add}
      adds={
        <p className="m-0 flex flex-wrap items-baseline gap-2 type-body-sm">
          <span className="font-mono text-fg-1">{change.poolName}</span>
          <span className="text-fg-3">Mirror · Whole disk</span>
        </p>
      }
      addedActions={<Button onClick={onDone}>Done</Button>}
    />
  );
}

/** Asks before the page is left once the disk was wiped or attached. */
function LeaveDialog({
  mode,
  onStay,
  onLeave,
}: {
  readonly mode: MirrorDiskMode;
  readonly onStay: () => void;
  readonly onLeave: () => void;
}) {
  return (
    <Dialog
      title={`Leave ${mirrorTitles[mode]}?`}
      description="What was done so far stays done. Come back to go on."
      onClose={onStay}
      actions={
        <>
          <Button variant="secondary" onClick={onStay}>
            Stay
          </Button>
          <Button onClick={onLeave}>Leave</Button>
        </>
      }
    />
  );
}

/** What Cancel leaves behind, by the step. */
function backOutNote(step: MirrorDiskStep, change: MirrorDiskChange | undefined): string {
  if (step === "pick") return "Nothing has changed on any disk.";
  if (step === "wipe") return change?.preparation?.wiped == null ? "Nothing has changed on the disk." : "The disk stays wiped and empty.";
  if (step === "attach") return "The disk stays wiped and empty; the pool is unchanged.";
  return change?.mode === "replace"
    ? "The disk is in the pool already. Add it so NotLost knows it."
    : "The pool is a Mirror already. Add the disk so NotLost knows it.";
}

/**
 * `/pools/:poolId/mirror/add` and `/pools/:poolId/mirror/replace?member=`: makes a Single Pool a Mirror on a second
 * disk, or gives a Mirror a new disk in place of one that is missing or failing. On entry it starts the flow, which
 * holds the Pool awake; the disk picked stays in the address as `busId` until Attach stores it. Leaving gives the
 * Pool back.
 */
export function MirrorDiskPage({ mode }: { readonly mode: MirrorDiskMode }) {
  const { poolId = "" } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const member = mode === "replace" ? params.get("member") : null;
  const pickedBusId = params.get("busId") || null;
  const flow = useMemo<MirrorDiskFlow>(() => ({ poolId, mode, member }), [poolId, mode, member]);

  const poolQuery = usePoolQuery(poolId);
  const pool = poolQuery.data;
  const imported = pool !== undefined && isPoolImported(pool.state);
  usePageBreadcrumbs(
    pool === undefined
      ? null
      : [{ label: "Disks", to: "/disks" }, { label: pool.name, to: poolPath(pool.id) }, { label: mirrorTitles[mode] }],
  );

  // Starts on entry, and again once the Pool is awake after it was refused as asleep.
  const start = useStartMirrorDisk(flow);
  const { mutate: startFlow, isSuccess: started } = start;
  const tried = useRef<string | null>(null);
  useEffect(() => {
    if (started) return;
    const attempt = `${mode}:${member ?? ""}:${imported ? "awake" : "asleep"}`;
    if (tried.current === attempt) return;
    tried.current = attempt;
    startFlow();
  }, [mode, member, imported, started, startFlow]);

  const query = useMirrorDiskQuery(flow, pickedBusId, started);
  const change = query.data;
  const leave = useLeaveMirrorDisk(poolId);
  const { mutate: leaveFlow } = leave;

  // Leaving goes to the Pool's Overview; once done, with what was done.
  const [leaving, setLeaving] = useState<{ readonly state: MirrorDiskDoneState | null } | null>(null);
  const exit = useCallback(() => {
    leaveFlow();
    setLeaving({ state: null });
  }, [leaveFlow]);

  const preparation = change?.preparation ?? null;
  const added = preparation?.addition?.status === "added";
  const changed = change !== undefined && (preparation?.wiped != null || change.step === "attach" || change.step === "add");
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) => started && leaving === null && !added && currentLocation.pathname !== nextLocation.pathname,
  );
  const blocked = blocker.state === "blocked";
  // After the blocker, so it sees `leaving` before the navigation.
  useEffect(() => {
    if (leaving !== null) void navigate(poolPath(poolId), leaving.state === null ? {} : { state: leaving.state });
  }, [leaving, navigate, poolId]);
  // Leaving before anything changed asks nothing; it still gives the Pool back.
  useEffect(() => {
    if (blocked && !changed) {
      leaveFlow();
      blocker.proceed?.();
    }
  }, [blocked, changed, blocker, leaveFlow]);

  const finish = () => {
    leaveFlow();
    const done: MirrorDiskDone = {
      mode,
      added: preparation?.addition?.label ?? null,
      leaving: change?.leaving == null ? null : { label: change.leaving.diskLabel, fate: change.leaving.diskFate },
    };
    setLeaving({ state: { mirrorDiskDone: done } });
  };

  const keepParams = (busId: string | null) => {
    const next: Record<string, string> = {};
    if (member !== null) next["member"] = member;
    if (busId !== null) next["busId"] = busId;
    setParams(next, { replace: busId === null });
  };

  const leaveDialog =
    blocked && changed ? (
      <LeaveDialog
        mode={mode}
        onStay={() => blocker.reset?.()}
        onLeave={() => {
          leaveFlow();
          blocker.proceed?.();
        }}
      />
    ) : null;

  const startBlock = errorCode(start.error);
  const current: MirrorDiskStep = change === undefined ? (pickedBusId === null ? "pick" : "wipe") : change.step;
  const backOut: BackOut = { note: backOutNote(current, change), onCancel: exit };

  let card: React.ReactNode;
  if (mode === "replace" && member === null) {
    card = (
      <Alert tone="danger" title="No disk to replace">
        Open Replace from a disk of the pool's Status.
      </Alert>
    );
  } else if (change === undefined) {
    if (
      start.isError &&
      (startBlock === "asleep" ||
        startBlock === "read-only" ||
        startBlock === "run-active" ||
        startBlock === "resilvering" ||
        startBlock === "wrong-layout")
    ) {
      card = <BlockedCard place={placeOf(current, mode)} block={startBlock} mode={mode} pool={pool} backOut={backOut} />;
    } else if (start.isError) {
      card = (
        <PageError
          title={`Couldn't start ${mirrorTitles[mode]}`}
          error={new Error(mirrorErrorText(start.error, mode))}
          onRetry={() => startFlow()}
        />
      );
    } else if (query.isError) {
      card = (
        <PageError
          title="Couldn't read the pool"
          error={new Error(mirrorErrorText(query.error, mode))}
          onRetry={() => void query.refetch()}
        />
      );
    } else card = <PageLoading label="Reading the pool…" />;
  } else if (change.blocked !== null && !added) {
    card = <BlockedCard place={placeOf(current, mode)} block={change.blocked} mode={mode} pool={pool} backOut={backOut} />;
  } else if (current === "pick" || (preparation === null && current !== "attach")) {
    card = (
      <PickStep
        place={placeOf("pick", mode)}
        offered={{
          candidates: change.candidates,
          tooSmallLine: tooSmallLine(change),
          refresh: () => void query.refetch(),
          refreshing: query.isFetching,
        }}
        onPicked={keepParams}
        onCancel={exit}
      />
    );
  } else {
    const busId = change.busId ?? pickedBusId ?? preparation?.busId ?? "";
    if (current === "wipe" && preparation !== null) {
      card = <WipeCard flow={flow} busId={busId} preparation={preparation} backOut={backOut} />;
    } else if (current === "attach") {
      card = <AttachCard flow={flow} change={change} busId={busId} backOut={backOut} onAttached={() => keepParams(null)} />;
    } else if (preparation !== null) {
      card = (
        <AddCard
          flow={flow}
          change={change}
          busId={busId}
          preparation={preparation}
          backOut={{ ...backOut, onCancel: added ? null : exit }}
          onDone={finish}
        />
      );
    }
  }

  const timeline = timelineOf({
    mode,
    current,
    failed:
      change?.activity?.status === "failed"
        ? "attach"
        : preparation?.activity?.status === "failed" && preparation.activity.step === "wipe"
          ? "wipe"
          : preparation?.addition?.status === "refused"
            ? "add"
            : null,
    done: added,
    doneText: change === undefined ? {} : doneTextOf(change),
  });

  if (pool === undefined && poolQuery.isError) {
    return (
      <MirrorFrame mode={mode} timeline={timeline}>
        <PageError title="Couldn't load the pool" error={poolQuery.error} onRetry={() => void poolQuery.refetch()} />
      </MirrorFrame>
    );
  }

  return (
    <MirrorFrame
      mode={mode}
      timeline={timeline}
      {...(change === undefined ? {} : { description: <Description change={change} preparation={preparation} /> })}
    >
      {card}
      {leaveDialog}
    </MirrorFrame>
  );
}
