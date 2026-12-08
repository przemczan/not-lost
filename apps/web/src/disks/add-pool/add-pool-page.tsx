import type { PoolAddition, PoolAdditionExportedPool, PoolAdditionSpace, PoolSpace, PoolSpaceView } from "@notlost/contracts";
import {
  Alert,
  Button,
  Card,
  categoryOfPartition,
  DescriptionList,
  Disclosure,
  DiskLayoutBar,
  Input,
  PageHeader,
  RadioGroup,
  Timeline,
  type DiskLayoutSegment,
  type TimelineItem,
} from "@notlost/design-system";
import { useEffect, useId, useState } from "react";
import type * as React from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { TypedConfirmationDialog, type ConfirmOutcome } from "../../confirmations/index.ts";
import { usePageBreadcrumbs } from "../../frame/index.ts";
import { poolPath } from "../../pools/index.ts";
import { PageError, PageLoading, RouterButtonLink, SizeInput, type SizeAmount } from "../../ui/index.ts";
import { formatSize } from "../format-bytes.ts";
import { partitionBytes, poolNameProblem, StepCard, type BackOut, type StepPlace } from "../prepare/index.ts";
import { StepList } from "../step-list.tsx";
import { errorCode, errorMessage } from "../use-disk-action.ts";
import {
  additionSpaceLine,
  addPoolStepLabels,
  addPoolSteps,
  blockText,
  currentProgress,
  progressSteps,
  spaceKey,
  spaceNote,
  spaceTitle,
  type AddPoolStep,
} from "./add-pool-labels.ts";
import {
  isFinished,
  useInvalidateAfterAddition,
  usePoolAdditionQuery,
  usePoolSpaceQuery,
  useStartPoolAddition,
} from "./add-pool-queries.ts";

const MIB = 1024 * 1024;
/** The least a new Partition takes, as the helper checks it. */
const MIN_PARTITION_BYTES = 64 * MIB;

const TITLE = "Add a pool";

const placeOf = (step: AddPoolStep): StepPlace => ({
  title: addPoolStepLabels[step],
  number: addPoolSteps.indexOf(step) + 1,
  count: addPoolSteps.length,
});

/** The page around every step, as Prepare's: the header, the step's card on the left, the steps as a Timeline on the right. */
function AddPoolFrame({
  description,
  timeline,
  children,
}: {
  readonly description: string | undefined;
  readonly timeline: TimelineItem[];
  readonly children: React.ReactNode;
}) {
  return (
    <>
      <PageHeader title={TITLE} {...(description === undefined ? {} : { description })} />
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
  readonly current: AddPoolStep;
  readonly failed: boolean;
  readonly done: boolean;
  readonly doneText: Partial<Record<AddPoolStep, string>>;
}

/** The steps as a Timeline, toned as Prepare's: done ones success with what they chose, the current one accent (danger once failed). */
function timelineOf({ current, failed, done, doneText }: TimelineState): TimelineItem[] {
  const at = addPoolSteps.indexOf(current);
  return addPoolSteps.map((step, index) => {
    const title = addPoolStepLabels[step];
    if (done || index < at) return { id: step, title, description: doneText[step], tone: "success", icon: "circle-check" };
    if (index === at) {
      return failed
        ? { id: step, title, description: "Failed", tone: "danger", icon: "circle-alert" }
        : { id: step, title, description: "Now", tone: "accent", icon: "circle-dot" };
    }
    return { id: step, title, tone: "neutral", icon: "circle-dot" };
  });
}

/** The free space's size: the rest of it, or a size typed in GB or TB. */
interface SizeChoice {
  readonly kind: "rest" | "size";
  readonly size: SizeAmount;
}

const restOfSpace: SizeChoice = { kind: "rest", size: { amount: "", unit: "GB" } };

/** What is wrong with the size typed for a new Partition in a free space of `gapBytes`; null when it fits. */
function sizeProblem(choice: SizeChoice, gapBytes: number): string | null {
  if (choice.kind === "rest") return null;
  const bytes = partitionBytes(choice.size);
  if (bytes === null) return "Enter a size above 0.";
  if (bytes < MIN_PARTITION_BYTES) return "A pool needs at least 64 MiB.";
  // The size shown is rounded, so it can read as the typed one: Rest of the free space takes it to the byte.
  if (bytes > gapBytes) return `Larger than the free space (${formatSize(gapBytes)}). To use all of it, choose Rest of the free space.`;
  return null;
}

/** The space as the Add's body takes it. */
function additionSpaceOf(space: PoolSpace, choice: SizeChoice): PoolAdditionSpace | null {
  if (space.kind === "free-space") {
    const bytes = choice.kind === "rest" ? "rest" : partitionBytes(choice.size);
    return bytes === null ? null : { kind: "free-space", startBytes: space.startBytes, sizeBytes: bytes };
  }
  if (space.kind === "refused-partition") return null;
  return { kind: space.kind, number: space.number };
}

/** "Free space · 500 GB" (or its size typed), "Partition 3 · 400 GB". */
function chosenLine(space: PoolSpace, choice: SizeChoice): string {
  if (space.kind !== "free-space") return `${spaceTitle(space)} · ${formatSize(space.sizeBytes)}`;
  const bytes = choice.kind === "rest" ? space.sizeBytes : (partitionBytes(choice.size) ?? space.sizeBytes);
  return `New partition in free space · ${formatSize(bytes)}`;
}

/** The Disk's spaces drawn as its layout: each Partition in its colour, free space as free. */
function spaceSegments(spaces: readonly PoolSpace[]): DiskLayoutSegment[] {
  return spaces.map((space) =>
    space.kind === "free-space"
      ? { key: spaceKey(space), name: "Free", sizeBytes: space.sizeBytes, category: "free" }
      : { key: spaceKey(space), name: spaceTitle(space), sizeBytes: space.sizeBytes, category: categoryOfPartition(space.number) },
  );
}

/** Space: each free space, empty Partition and destroyed pool's Partition to pick; the others disabled with why. */
function SpaceStep({
  view,
  refreshing,
  refreshError,
  onRefresh,
  selected,
  onSelect,
  choice,
  onChoice,
  backOut,
  onContinue,
}: {
  readonly view: PoolSpaceView;
  readonly refreshing: boolean;
  /** Why the last read again failed, as Check again shows it over the read before; null when it didn't. */
  readonly refreshError: unknown;
  readonly onRefresh: () => void;
  readonly selected: PoolSpace | null;
  readonly onSelect: (key: string) => void;
  readonly choice: SizeChoice;
  readonly onChoice: (choice: SizeChoice) => void;
  readonly backOut: BackOut;
  readonly onContinue: () => void;
}) {
  const sizeLabelId = useId();
  const sizeErrorId = useId();
  const [tried, setTried] = useState(false);

  if (view.blocked !== null) {
    const { title, text } = blockText(view.blocked);
    const layoutBlock = view.blocked === "wrong-table" || view.blocked === "whole-disk-pool" || view.blocked === "no-space";
    return (
      <StepCard step={placeOf("space")} backOut={backOut}>
        <Alert
          tone="warning"
          title={title}
          action={
            layoutBlock ? null : (
              <Button variant="secondary" size="sm" loading={refreshing} onClick={onRefresh}>
                Check again
              </Button>
            )
          }
        >
          <span className="block">{text}</span>
          {refreshError !== null && <span className="block text-danger-fg">Couldn't check again: {errorMessage(refreshError)}</span>}
        </Alert>
      </StepCard>
    );
  }

  const gap = selected?.kind === "free-space" ? selected.sizeBytes : null;
  const problem = gap === null ? null : sizeProblem(choice, gap);
  const shownProblem = problem !== null && (tried || choice.size.amount.trim() !== "") ? problem : null;

  return (
    <StepCard
      step={placeOf("space")}
      backOut={backOut}
      actions={
        <Button
          disabled={selected === null}
          onClick={() => {
            setTried(true);
            if (problem === null) onContinue();
          }}
        >
          Continue
        </Button>
      }
    >
      {refreshError !== null && (
        <Alert tone="danger" title="Couldn't read the disk again">
          The spaces below are from the last read. {errorMessage(refreshError)}
        </Alert>
      )}
      {view.sizeBytes !== null && view.spaces.length > 0 && (
        <DiskLayoutBar label="Disk layout" sizeBytes={view.sizeBytes} segments={spaceSegments(view.spaces)} />
      )}
      <RadioGroup
        label="Where the new pool goes"
        name="pool-space"
        value={selected === null ? "" : spaceKey(selected)}
        onChange={onSelect}
        options={view.spaces.map((space) => ({
          value: spaceKey(space),
          label: spaceTitle(space),
          description: `${formatSize(space.sizeBytes)} · ${spaceNote(space)}`,
          disabled: space.kind === "refused-partition",
        }))}
      />
      {selected?.kind === "free-space" && (
        <div className="flex flex-col gap-2">
          <RadioGroup
            label="Size of the new partition"
            name="partition-size"
            value={choice.kind}
            onChange={(value) => onChoice({ ...choice, kind: value === "size" ? "size" : "rest" })}
            options={[
              { value: "rest", label: "Rest of the free space", description: formatSize(selected.sizeBytes) },
              { value: "size", label: "A size", description: "In GB or TB, rounded down to whole MiB." },
            ]}
          />
          {choice.kind === "size" && (
            <div className="flex flex-col gap-1">
              <span id={sizeLabelId} className="type-label text-fg-1">
                Size
              </span>
              <SizeInput
                label="Size"
                aria-labelledby={sizeLabelId}
                {...(shownProblem === null ? {} : { "aria-describedby": sizeErrorId, "aria-invalid": true })}
                value={choice.size}
                onChange={(size) => onChoice({ ...choice, size })}
              />
              {shownProblem !== null && (
                <span id={sizeErrorId} className="type-body-sm text-danger-fg">
                  {shownProblem}
                </span>
              )}
            </div>
          )}
        </div>
      )}
      {selected?.kind === "destroyed-pool" && (
        <Alert tone="warning">
          The label of the destroyed pool <span className="font-mono">{selected.oldPool.name}</span> is cleared before the new pool is made.
          You type its name to confirm.
        </Alert>
      )}
    </StepCard>
  );
}

/** Pool: the new Pool's name, checked as it is typed, and the defaults it is made with. */
function PoolStep({
  name,
  onName,
  taken,
  backOut,
  onBack,
  onContinue,
}: {
  readonly name: string;
  readonly onName: (name: string) => void;
  readonly taken: readonly string[];
  readonly backOut: BackOut;
  readonly onBack: () => void;
  readonly onContinue: () => void;
}) {
  const [tried, setTried] = useState(false);
  const trimmed = name.trim();
  const problem = trimmed === "" ? (tried ? "Enter a pool name." : null) : poolNameProblem(trimmed, taken, []);
  const submit = () => {
    setTried(true);
    if (trimmed !== "" && problem === null) onContinue();
  };
  return (
    <StepCard
      step={placeOf("pool")}
      backOut={backOut}
      actions={
        <>
          <Button variant="secondary" onClick={onBack}>
            Back
          </Button>
          <Button onClick={submit}>Continue</Button>
        </>
      }
    >
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Input
          label="Pool name"
          hint="Letters, digits, _ . : and -, starting with a letter."
          inputClassName="font-mono"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          value={name}
          onChange={(event) => onName(event.target.value)}
          {...(problem === null ? {} : { error: problem })}
        />
      </form>
      <Disclosure title="Pool defaults">
        The pool is a Single pool made with ashift 12 (4K sectors), lz4 compression and access time off. You can change compression and
        access time later in its root dataset's properties.
      </Disclosure>
    </StepCard>
  );
}

/** Create: what is made, that the Disk's other Pools are exported meanwhile, then Add pool (through a typed confirmation for a destroyed pool). */
function CreateStep({
  view,
  space,
  choice,
  name,
  backOut,
  onBack,
  onStarted,
}: {
  readonly view: PoolSpaceView;
  readonly space: PoolSpace;
  readonly choice: SizeChoice;
  readonly name: string;
  readonly backOut: BackOut;
  readonly onBack: () => void;
  readonly onStarted: (addition: PoolAddition) => void;
}) {
  const start = useStartPoolAddition(view.diskId);
  const [confirming, setConfirming] = useState(false);
  const body = additionSpaceOf(space, choice);
  const destroyed = space.kind === "destroyed-pool" ? space : null;
  const others = view.pools.map((pool) => pool.name);

  const go = () => {
    if (body === null) return;
    if (destroyed !== null) setConfirming(true);
    else start.mutate({ space: body, name }, { onSuccess: onStarted });
  };

  return (
    <StepCard
      step={placeOf("create")}
      backOut={backOut}
      actions={
        <>
          <Button variant="secondary" disabled={start.isPending} onClick={onBack}>
            Back
          </Button>
          <Button variant={destroyed === null ? "primary" : "danger"} loading={start.isPending && !confirming} onClick={go}>
            {destroyed === null ? "Add pool" : "Add pool…"}
          </Button>
        </>
      }
    >
      <DescriptionList
        items={[
          { label: "Disk", value: view.diskLabel },
          { label: "Space", value: chosenLine(space, choice) },
          { label: "Pool", value: name, mono: true },
          { label: "Layout", value: "Single" },
        ]}
      />
      {others.length > 0 && (
        <Alert tone="info" title="The disk's other pools are exported meanwhile">
          <span className="font-mono">{others.join(", ")}</span> {others.length === 1 ? "is" : "are"} exported while the pool is added, and
          imported again afterwards, even if adding fails. Runs on this disk wait until then.
        </Alert>
      )}
      {destroyed !== null && (
        <Alert tone="warning">
          Partition {destroyed.number} holds the label of the destroyed pool <span className="font-mono">{destroyed.oldPool.name}</span>.
          The label is cleared first.
        </Alert>
      )}
      {start.isError && !confirming && (
        <Alert tone="danger" title="Couldn't add the pool">
          {errorMessage(start.error)}
        </Alert>
      )}
      {confirming && destroyed !== null && body !== null && view.busId !== null && (
        <TypedConfirmationDialog
          request={{ operation: "partition.clearDestroyedPool", target: view.busId, partition: destroyed.number }}
          title={
            <>
              Clear the label of <span className="font-mono">{destroyed.oldPool.name}</span>?
            </>
          }
          description={`The destroyed pool's label on Partition ${destroyed.number} is cleared, then ${name} is made there. The old pool can't be brought back after this.`}
          action="Clear label and add pool"
          busyAction="Adding…"
          noun="label clear"
          onConfirm={async (confirmation): Promise<ConfirmOutcome> => {
            try {
              onStarted(await start.mutateAsync({ space: body, name, confirmation }));
              return undefined;
            } catch (error) {
              // The dialog asks again for a used-up confirmation; a refusal of the Add itself (a name taken, a Pool
              // now in use, the space no longer free) closes it and stays on the card, as Add pool's does.
              if (errorCode(error)?.startsWith("confirmation-") === true) throw error;
              setConfirming(false);
              return "taken-over";
            }
          }}
          onDone={() => setConfirming(false)}
          onClose={() => {
            setConfirming(false);
            start.reset();
          }}
        />
      )}
    </StepCard>
  );
}

/** The Pools the Add exported: each imported again, still waiting for it, or failed with the host's message. */
function ExportedPools({ pools }: { readonly pools: readonly PoolAdditionExportedPool[] }) {
  if (pools.length === 0) return null;
  return (
    <section aria-label="The disk's other pools" className="flex flex-col gap-1">
      <h4 className="m-0 type-label text-fg-1">The disk's other pools</h4>
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {pools.map((pool) => (
          <li key={pool.guid} className="type-body-sm">
            <span className="font-mono text-fg-1">{pool.name}</span>{" "}
            {pool.reimported === true ? (
              <span className="text-fg-2">imported again</span>
            ) : pool.reimported === false ? (
              <span className="text-danger-fg">
                not imported again: <span className="font-mono">{pool.message ?? "The host gave no reason."}</span>
              </span>
            ) : (
              <span className="text-fg-3">not imported again yet</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A failed Add's Back out: whether the Pools it exported are imported again, naming those that aren't; none when it exported none. */
function reimportNote(pools: readonly PoolAdditionExportedPool[]): string {
  if (pools.length === 0) return "";
  const left = pools.filter((pool) => pool.reimported !== true).map((pool) => pool.name);
  if (left.length === 0) return "The disk's other pools are imported again.";
  return `${left.join(", ")} ${left.length === 1 ? "isn't" : "aren't"} imported again.`;
}

/** Create, once the Add started: its progress, then the new Pool, or the host's message and Try again. */
function AdditionCard({
  addition,
  onTryAgain,
  onLeave,
}: {
  readonly addition: PoolAddition;
  readonly onTryAgain: () => void;
  readonly onLeave: () => void;
}) {
  const invalidate = useInvalidateAfterAddition(addition.diskId);
  const finished = isFinished(addition);
  useEffect(() => {
    if (finished) void invalidate();
  }, [finished, invalidate]);

  if (addition.step === "done") {
    const poolId = addition.poolId;
    return (
      <StepCard
        step={placeOf("create")}
        backOut={{ note: "NotLost keeps the new pool safe now.", onCancel: null }}
        actions={
          poolId === null ? null : (
            <>
              <RouterButtonLink variant="secondary" to={`/jobs/new?poolId=${encodeURIComponent(poolId)}`}>
                Create sync job
              </RouterButtonLink>
              <RouterButtonLink to={poolPath(poolId)}>Open pool</RouterButtonLink>
            </>
          )
        }
      >
        <Alert tone="success" title="Pool added">
          <span className="font-mono">{addition.poolName}</span> is added to {addition.diskLabel}.
        </Alert>
        <ExportedPools pools={addition.exportedPools} />
      </StepCard>
    );
  }

  if (addition.step === "failed") {
    return (
      <StepCard
        step={placeOf("create")}
        backOut={{ note: reimportNote(addition.exportedPools), onCancel: onLeave }}
        actions={<Button onClick={onTryAgain}>Try again</Button>}
      >
        <Alert tone="danger" title="Couldn't add the pool">
          <span className="block font-mono">{addition.error?.message ?? "The host gave no reason."}</span>
        </Alert>
        <ExportedPools pools={addition.exportedPools} />
      </StepCard>
    );
  }

  return (
    <StepCard step={placeOf("create")} backOut={{ note: "Adding goes on if you leave this page.", onCancel: null }}>
      <p className="m-0 type-body text-fg-2">
        Adding <span className="font-mono text-fg-1">{addition.poolName}</span> on {additionSpaceLine(addition.space)}.
      </p>
      <StepList label="Adding the pool" steps={progressSteps(addition)} current={currentProgress(addition)} />
    </StepCard>
  );
}

/**
 * `/disks/:diskId/add-pool`: a new Single Pool on a Disk that is already added, in its free space, on an empty
 * Partition, or on a Partition left by a destroyed pool (platform 0017). Space and Pool are chosen here; Create starts
 * the Add, whose id stays in the address as `additionId`, so a reload follows it.
 */
export function AddPoolPage() {
  const { diskId = "" } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const additionId = params.get("additionId") || null;
  const diskPath = `/disks/${encodeURIComponent(diskId)}`;

  const spaceQuery = usePoolSpaceQuery(diskId, additionId === null);
  const additionQuery = usePoolAdditionQuery(additionId);
  const view = spaceQuery.data;
  const addition = additionQuery.data;

  const [step, setStep] = useState<AddPoolStep>("space");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [choice, setChoice] = useState<SizeChoice>(restOfSpace);
  const [name, setName] = useState("");

  const diskLabel = addition?.diskLabel ?? view?.diskLabel;
  usePageBreadcrumbs(
    diskLabel === undefined ? null : [{ label: "Disks", to: "/disks" }, { label: diskLabel, to: diskPath }, { label: TITLE }],
  );

  const selected = view?.spaces.find((space) => spaceKey(space) === selectedKey && space.kind !== "refused-partition") ?? null;
  const leave = () => void navigate(diskPath);
  const backOut: BackOut = { note: "Nothing has changed on the disk.", onCancel: leave };

  /** Back to Space with the Disk read again; Try again keeps the failed Add's name, even after a reload. */
  const startAgain = (poolName: string) => {
    setParams({}, { replace: true });
    setSelectedKey(null);
    setName(poolName);
    setStep("space");
  };

  let card: React.ReactNode;
  let current: AddPoolStep = step;
  if (additionId !== null) {
    current = "create";
    if (addition !== undefined) {
      card = <AdditionCard addition={addition} onTryAgain={() => startAgain(addition.poolName)} onLeave={leave} />;
    } else if (errorCode(additionQuery.error) === "not-found") {
      // No Add is stored under this id: reading it again won't find one.
      card = (
        <Alert
          tone="warning"
          title="This addition isn't stored"
          action={
            <div className="flex flex-wrap gap-2">
              <RouterButtonLink variant="secondary" size="sm" to={diskPath}>
                Open disk
              </RouterButtonLink>
              <Button variant="secondary" size="sm" onClick={() => startAgain("")}>
                Start again
              </Button>
            </div>
          }
        >
          The address names an Add of a pool NotLost has no record of. Open the disk to see its pools, or start again.
        </Alert>
      );
    } else if (additionQuery.isError) {
      card = (
        <PageError title="Couldn't read the pool's addition" error={additionQuery.error} onRetry={() => void additionQuery.refetch()} />
      );
    } else card = <PageLoading label="Reading the addition…" />;
  } else if (view === undefined) {
    current = "space";
    card = spaceQuery.isError ? (
      <PageError title="Couldn't read the disk" error={spaceQuery.error} onRetry={() => void spaceQuery.refetch()} />
    ) : (
      <PageLoading label="Reading the disk…" />
    );
  } else if (step === "space" || selected === null) {
    current = "space";
    card = (
      <SpaceStep
        view={view}
        refreshing={spaceQuery.isFetching}
        refreshError={spaceQuery.isError && !spaceQuery.isFetching ? spaceQuery.error : null}
        onRefresh={() => void spaceQuery.refetch()}
        selected={selected}
        onSelect={(key) => {
          setSelectedKey(key);
          setChoice(restOfSpace);
        }}
        choice={choice}
        onChoice={setChoice}
        backOut={backOut}
        onContinue={() => setStep("pool")}
      />
    );
  } else if (step === "pool") {
    card = (
      <PoolStep
        name={name}
        onName={setName}
        taken={view.takenPoolNames}
        backOut={backOut}
        onBack={() => setStep("space")}
        onContinue={() => setStep("create")}
      />
    );
  } else {
    card = (
      <CreateStep
        view={view}
        space={selected}
        choice={choice}
        name={name.trim()}
        backOut={backOut}
        onBack={() => setStep("pool")}
        onStarted={(started) => setParams({ additionId: started.id }, { replace: true })}
      />
    );
  }

  const doneText: Partial<Record<AddPoolStep, string>> =
    addition === undefined
      ? {
          ...(selected === null ? {} : { space: chosenLine(selected, choice) }),
          ...(name.trim() === "" ? {} : { pool: name.trim() }),
        }
      : { space: additionSpaceLine(addition.space), pool: addition.poolName, create: "Pool added" };
  const timeline = timelineOf({ current, failed: addition?.step === "failed", done: addition?.step === "done", doneText });
  const size = view?.sizeBytes ?? null;
  const description = diskLabel === undefined ? undefined : size === null ? diskLabel : `${diskLabel} · ${formatSize(size)}`;

  return (
    <AddPoolFrame description={description} timeline={timeline}>
      {card}
    </AddPoolFrame>
  );
}
