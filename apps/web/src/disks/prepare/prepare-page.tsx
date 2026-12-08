import type { DiskPreparation, PreparationStep } from "@notlost/contracts";
import { Alert, Button, Card, Dialog, PageHeader, Timeline, useToast, type TimelineItem } from "@notlost/design-system";
import { useCallback, useEffect, useState } from "react";
import type * as React from "react";
import { useBeforeUnload, useBlocker, useNavigate, useSearchParams } from "react-router";
import { TypedConfirmationDialog } from "../../confirmations/index.ts";
import { PageError, PageLoading } from "../../ui/index.ts";
import { errorMessage } from "../use-disk-action.ts";
import { AddStep } from "./add-step.tsx";
import { PartitionsStep } from "./partitions-step.tsx";
import { PickStep } from "./pick-step.tsx";
import { PoolsStep } from "./pools-step.tsx";
import { stepActivity } from "./prepare-activity.ts";
import { diskLine, diskName, plural, stepLabels, steps, wipedLine } from "./prepare-labels.ts";
import { useBackToPartitions, usePreparationQuery, useDestroyPreparedPool, useWipeDisk } from "./prepare-queries.ts";
import { type BackOut, StepCard } from "./step-card.tsx";
import { WipeStep } from "./wipe-step.tsx";

const DISKS_PATH = "/disks";

/** The page around every step: the header, the current step's card on the left, and the steps as a Timeline on the right. */
function PrepareFrame({
  description,
  timeline,
  children,
}: {
  readonly description?: string | undefined;
  readonly timeline: TimelineItem[];
  readonly children: React.ReactNode;
}) {
  return (
    <>
      <PageHeader title="Prepare a disk" {...(description === undefined ? {} : { description })} />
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
  /** The step shown now. */
  readonly current: PreparationStep;
  /** The step whose work failed, if any. */
  readonly failed: PreparationStep | null;
  /** Every step is done: the disk is added. */
  readonly done: boolean;
  /** What each done step did. */
  readonly doneText: Partial<Record<PreparationStep, string>>;
}

/** The steps as a Timeline: done ones success-toned with what they did, the current one accent (danger once failed), the rest neutral. */
function timelineOf({ current, failed, done, doneText }: TimelineState): TimelineItem[] {
  const at = steps.indexOf(current);
  return steps.map((step, index) => {
    if (done || index < at) {
      return { id: step, title: stepLabels[step], description: doneText[step], tone: "success", icon: "circle-check" };
    }
    if (index === at) {
      return failed === step
        ? { id: step, title: stepLabels[step], description: "Failed", tone: "danger", icon: "circle-alert" }
        : { id: step, title: stepLabels[step], description: "Now", tone: "accent", icon: "circle-dot" };
    }
    return { id: step, title: stepLabels[step], tone: "neutral", icon: "circle-dot" };
  });
}

function doneTextOf(preparation: DiskPreparation): Partial<Record<PreparationStep, string>> {
  const { disk, addition } = preparation;
  const created = preparation.pools.filter((pool) => pool.status === "created");
  return {
    pick: disk === null ? preparation.busId : diskLine(disk),
    wipe: wipedLine(preparation.wiped),
    partitions: preparation.wholeDisk ? "Whole disk" : plural(preparation.partitions.length, "partition"),
    pools: `${plural(created.length, "pool")} created`,
    ...(addition?.status === "added" ? { add: `Added as ${addition.label}` } : {}),
  };
}

/** Which step failed: the host's activity, a failed Pool row, or a refused Add disk. */
function failedStepOf(preparation: DiskPreparation, wipeFailed: boolean): PreparationStep | null {
  if (preparation.activity?.status === "failed") return preparation.activity.step;
  if (wipeFailed) return "wipe";
  if (preparation.addition?.status === "refused") return "add";
  if (preparation.pools.some((pool) => pool.status === "failed")) return "pools";
  return null;
}

/** The disk is no longer listed by the host. */
function DiskGone({ step, onPickAnother }: { readonly step: PreparationStep; readonly onPickAnother: () => void }) {
  return (
    <StepCard step={step} backOut={{ note: "The disk keeps what was done so far.", onCancel: null }}>
      <Alert
        tone="warning"
        title="The disk is gone"
        action={
          <Button variant="secondary" size="sm" onClick={onPickAnother}>
            Pick another disk
          </Button>
        }
      >
        The host no longer lists this disk; it may have been unplugged. Plug it in again to go on, or pick another disk.
      </Alert>
    </StepCard>
  );
}

/** The helper restarted, so it no longer knows the disk is being prepared. */
function StartAgain({
  step,
  preparation,
  backOut,
  onStartAgain,
  onGoOn,
}: {
  readonly step: PreparationStep;
  readonly preparation: DiskPreparation;
  readonly backOut: BackOut;
  readonly onStartAgain: () => void;
  readonly onGoOn: () => void;
}) {
  const created = preparation.createdPools.map((pool) => pool.name);
  return (
    <StepCard step={step} backOut={backOut}>
      {created.length === 0 ? (
        <Alert
          tone="warning"
          title="Start again"
          action={
            <Button variant="secondary" size="sm" onClick={onStartAgain}>
              Start again
            </Button>
          }
        >
          NotLost's helper restarted, so it no longer knows this disk is being prepared. Start again goes back to Wipe with the same disk,
          which takes a moment, as the disk is nearly empty.
        </Alert>
      ) : (
        <Alert
          tone="warning"
          title="Go on to Add disk"
          action={
            <Button variant="secondary" size="sm" onClick={onGoOn}>
              Go on to Add disk
            </Button>
          }
        >
          NotLost's helper restarted, so it no longer knows this disk is being prepared. The {created.length === 1 ? "pool" : "pools"}{" "}
          <span className="font-mono">{created.join(", ")}</span> {created.length === 1 ? "is" : "are"} on it already: the disk can't be
          wiped while they are imported, and they can't be destroyed until the disk is added. Add the disk with the pools it holds.
        </Alert>
      )}
    </StepCard>
  );
}

/** Asks before the page is left mid-flow: the disk keeps what was done so far and isn't added. */
function LeaveDialog({ onStay, onLeave }: { readonly onStay: () => void; readonly onLeave: () => void }) {
  return (
    <Dialog
      title="Leave Prepare a disk?"
      description="The disk keeps what was done so far and isn't added. Come back to Prepare a disk with it plugged in to go on."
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

/** The note and Cancel of a step's Back out, by what was done so far. */
function backOutOf(
  step: PreparationStep,
  preparation: DiskPreparation,
  leave: () => void,
  backOutPools: () => void,
  destroying: boolean,
): BackOut {
  const created = preparation.createdPools.length > 0;
  if (step === "wipe") {
    return { note: preparation.wiped === null ? "Nothing has changed on the disk." : "The disk stays wiped and empty.", onCancel: leave };
  }
  if (created && preparation.startAgain) return { note: "The new pools can't be destroyed until the disk is added.", onCancel: null };
  if (created && (step === "pools" || step === "add")) {
    return {
      note: "Cancel destroys the new pools first, as a disk with imported pools can't be wiped again.",
      onCancel: backOutPools,
      busy: destroying,
    };
  }
  return {
    note:
      preparation.partitions.length === 0
        ? "The disk stays wiped and empty."
        : "The disk keeps its partition table; the next Prepare wipes it again.",
    onCancel: leave,
  };
}

function Preparation({ busId, onPickAnother }: { readonly busId: string; readonly onPickAnother: () => void }) {
  const navigate = useNavigate();
  const toast = useToast();
  const query = usePreparationQuery(busId);
  const wipe = useWipeDisk(busId);
  const destroy = useDestroyPreparedPool(busId);
  const backToPartitions = useBackToPartitions(busId);
  const [wipeOpen, setWipeOpen] = useState(false);
  /** The wipe is Back on Pools: the partitions are written, so only a wipe takes them away. */
  const [wipeGoesBack, setWipeGoesBack] = useState(false);
  const [startOver, setStartOver] = useState(false);
  const [goOn, setGoOn] = useState(false);
  /** Back out after Pools: the created pools still to destroy, the first one's confirmation open. */
  const [destroyQueue, setDestroyQueue] = useState<readonly string[]>([]);

  const preparation = query.data;
  const added = preparation?.addition?.status === "added";
  const midFlow =
    preparation !== undefined &&
    !added &&
    !preparation.diskGone &&
    (preparation.beingPrepared || preparation.wiped !== null || preparation.createdPools.length > 0);

  // Back out leaves on purpose; anything else asks first while the disk is mid-flow. The blocker sees `leaving` once it
  // renders, so the navigation waits for that render.
  const [leaving, setLeaving] = useState(false);
  const leave = useCallback(() => setLeaving(true), []);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) => midFlow && !leaving && currentLocation.pathname !== nextLocation.pathname,
  );
  useEffect(() => {
    if (leaving) void navigate(DISKS_PATH);
  }, [leaving, navigate]);
  useBeforeUnload(
    useCallback(
      (event: BeforeUnloadEvent) => {
        if (midFlow) event.preventDefault();
      },
      [midFlow],
    ),
  );

  const leaveDialog = blocker.state === "blocked" ? <LeaveDialog onStay={() => blocker.reset()} onLeave={() => blocker.proceed()} /> : null;

  if (preparation === undefined) {
    return (
      <PrepareFrame timeline={timelineOf({ current: "wipe", failed: null, done: false, doneText: { pick: busId } })}>
        {query.isPending ? (
          <PageLoading label="Reading the disk…" />
        ) : (
          <>
            <PageError title="Couldn't read the disk" error={query.error} onRetry={() => void query.refetch()} />
            <div>
              <Button variant="secondary" onClick={onPickAnother}>
                Pick another disk
              </Button>
            </div>
          </>
        )}
        {leaveDialog}
      </PrepareFrame>
    );
  }

  const created = preparation.createdPools;
  let shown: PreparationStep = preparation.step === "pick" ? "wipe" : preparation.step;
  const overStartAgain = preparation.startAgain && ((startOver && created.length === 0) || (goOn && created.length > 0));
  if (overStartAgain) shown = created.length === 0 ? "wipe" : "add";

  const wipeActivity = stepActivity(preparation, "wipe", wipe);
  const name = diskName({ model: preparation.disk?.model ?? null, product: preparation.disk?.product ?? busId });
  const backOut = backOutOf(shown, preparation, leave, () => setDestroyQueue(created.map((pool) => pool.name)), destroyQueue.length > 0);

  let card: React.ReactNode;
  if (preparation.diskGone) card = <DiskGone step={shown} onPickAnother={onPickAnother} />;
  else if (preparation.startAgain && !overStartAgain && !added) {
    card = (
      <StartAgain
        step={shown}
        preparation={preparation}
        backOut={backOut}
        onStartAgain={() => setStartOver(true)}
        onGoOn={() => setGoOn(true)}
      />
    );
  } else if (shown === "wipe") {
    card = (
      <WipeStep
        preparation={preparation}
        onWipe={() => setWipeOpen(true)}
        running={wipeActivity.running}
        failure={wipeActivity.failure}
        backOut={backOut}
      />
    );
  } else if (shown === "partitions") card = <PartitionsStep preparation={preparation} backOut={backOut} />;
  else if (shown === "pools") {
    // Whole disk wrote nothing, so Back only drops the choice; written partitions go only with a wipe.
    const onBack = preparation.wholeDisk
      ? () => backToPartitions.mutate({})
      : () => {
          setWipeGoesBack(true);
          setWipeOpen(true);
        };
    const back = {
      onBack,
      running: backToPartitions.isPending || wipe.isPending,
      failure: backToPartitions.isError ? errorMessage(backToPartitions.error) : null,
    };
    card = <PoolsStep preparation={preparation} backOut={backOut} back={back} />;
  } else card = <AddStep preparation={preparation} backOut={backOut} />;

  const destroying = destroyQueue[0];
  const timeline = timelineOf({
    current: shown,
    failed: failedStepOf(preparation, wipeActivity.failure !== null),
    done: added,
    doneText: doneTextOf(preparation),
  });

  return (
    <PrepareFrame description={preparation.disk === null ? undefined : diskLine(preparation.disk)} timeline={timeline}>
      {card}
      {wipeOpen && (
        <TypedConfirmationDialog
          request={{ operation: "disk.wipe", target: busId }}
          title={`Wipe ${name}?`}
          description={
            wipeGoesBack
              ? "The partitions are written on the disk, so going back to Partitions wipes it again. No pool is on it yet. This can't be undone."
              : "Its partition table and every signature are removed, so the data on it can't be used. The data is removed, not destroyed beyond recovery: it isn't a secure erase. This can't be undone."
          }
          action="Wipe disk"
          busyAction="Wiping…"
          noun="wipe"
          onConfirm={async (confirmation) => {
            await wipe.mutateAsync({ confirmation });
          }}
          onDone={() => {
            setWipeOpen(false);
            setWipeGoesBack(false);
            setStartOver(false);
            toast.show({ tone: "success", title: `${name} wiped` });
          }}
          onClose={() => {
            setWipeOpen(false);
            setWipeGoesBack(false);
          }}
        />
      )}
      {destroying !== undefined && (
        <TypedConfirmationDialog
          key={destroying}
          request={{ operation: "pool.destroy", target: destroying }}
          title={
            <>
              Destroy pool <span className="font-mono">{destroying}</span>?
            </>
          }
          description="Back out destroys the pools this preparation created before it leaves. The pool is empty, as it was just created. This can't be undone."
          action="Destroy pool"
          busyAction="Destroying…"
          noun="destroy"
          onConfirm={async (confirmation) => {
            await destroy.mutateAsync({ pool: destroying, confirmation });
          }}
          onDone={() => {
            toast.show({ tone: "success", title: `${destroying} destroyed` });
            const rest = destroyQueue.slice(1);
            setDestroyQueue(rest);
            if (rest.length === 0) leave();
          }}
          onClose={() => setDestroyQueue([])}
        />
      )}
      {leaveDialog}
    </PrepareFrame>
  );
}

/**
 * `/disks/prepare`: turns a blank or used USB disk into a Disk with one or more Pools, in guided steps. With `?busId=`
 * the disk is picked, and the page reads it again and goes on at its first step not done.
 */
export function PreparePage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const busId = params.get("busId");

  if (busId === null || busId === "") {
    return (
      <PrepareFrame timeline={timelineOf({ current: "pick", failed: null, done: false, doneText: {} })}>
        <PickStep onPicked={(picked) => setParams({ busId: picked })} onCancel={() => void navigate(DISKS_PATH)} />
      </PrepareFrame>
    );
  }
  return <Preparation key={busId} busId={busId} onPickAnother={() => setParams({})} />;
}
