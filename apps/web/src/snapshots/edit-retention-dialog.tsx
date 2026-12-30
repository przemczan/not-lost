import {
  RETENTION_COUNT_MAX,
  type DatasetSummary,
  type PreviewRetentionBody,
  type RetentionPolicy,
  type RetentionSettings,
} from "@notlost/contracts";
import { Alert, Button, Dialog, Icon, Input, RadioGroup } from "@notlost/design-system";
import { useState } from "react";
import { errorMessage, formatSize } from "../disks/index.ts";
import { formatTime } from "../ui/index.ts";
import { BreakableName } from "./breakable-name.tsx";
import { datasetPath, formatRetentionCounts, inheritedRetention, listOfNames, snapshotCount, targetName } from "./snapshot-labels.ts";
import { useRetentionPreview, useSaveDatasetRetention, useSaveRetention } from "./snapshot-queries.ts";

type Field = keyof RetentionPolicy;

const fields: readonly { key: Field; label: string }[] = [
  { key: "days", label: "Days" },
  { key: "weeks", label: "Weeks" },
  { key: "months", label: "Months" },
  { key: "years", label: "Years" },
];

const COUNT_INVALID = `Enter a whole number from 0 to ${RETENTION_COUNT_MAX}.`;
const NOTHING_KEPT = "At least one count must be 1 or more.";

type Draft = Record<Field, string>;

/** A dataset's dialog: its own policy, or its parent's. */
type Mode = "own" | "parent";

function parseCount(text: string): number | null {
  if (!/^\d+$/.test(text.trim())) return null;
  const count = Number(text.trim());
  return count <= RETENTION_COUNT_MAX ? count : null;
}

const draftOf = (policy: RetentionPolicy): Draft => ({
  days: String(policy.days),
  weeks: String(policy.weeks),
  months: String(policy.months),
  years: String(policy.years),
});

/** The draft as a policy, or the field errors that keep it from being one. */
function readDraft(draft: Draft): { policy: RetentionPolicy | null; errors: Partial<Record<Field, string>> } {
  const counts: Partial<RetentionPolicy> = {};
  const errors: Partial<Record<Field, string>> = {};
  for (const { key } of fields) {
    const count = parseCount(draft[key]);
    if (count === null) errors[key] = COUNT_INVALID;
    else counts[key] = count;
  }
  const { days, weeks, months, years } = counts;
  if (days === undefined || weeks === undefined || months === undefined || years === undefined) return { policy: null, errors };
  if (days + weeks + months + years === 0) return { policy: null, errors: { days: NOTHING_KEPT } };
  return { policy: { days, weeks, months, years }, errors };
}

/**
 * What the next prune would remove under a lowered policy, one `dataset@name` per row, and the space; while the Pool
 * isn't imported, why it can't say. Reports how many would go, for the Save button.
 */
function PrunePreview({
  poolId,
  body,
  edited,
}: {
  readonly poolId: string;
  readonly body: PreviewRetentionBody;
  /** The dataset being edited; the rows of the datasets below it say they inherit. Null for the Pool's policy. */
  readonly edited: string | null;
}) {
  const preview = useRetentionPreview(poolId, body);
  if (preview.isPending) {
    return (
      <output className="flex items-center gap-2 type-body text-fg-2">
        <Icon name="loader-circle" className="animate-spin" />
        <span>Checking what the next prune would remove…</span>
      </output>
    );
  }
  if (preview.isError) {
    return (
      <Alert
        tone="danger"
        title="Couldn't check what the next prune would remove"
        action={
          <Button variant="secondary" size="sm" onClick={() => void preview.refetch()}>
            Try again
          </Button>
        }
      >
        {errorMessage(preview.error)}
      </Alert>
    );
  }
  const result = preview.data;
  if (!result.available) {
    return (
      <Alert tone="warning" title="The pool isn't imported">
        The snapshots the next prune would remove can't be listed until the pool is imported. You can still save.
      </Alert>
    );
  }
  if (result.wouldRemove.length === 0) {
    return (
      <Alert tone="info" title="Nothing to remove">
        The next prune wouldn't remove any snapshot.
      </Alert>
    );
  }
  return (
    <Alert tone="warning" title={`The next prune removes ${snapshotCount(result.wouldRemove.length)}`}>
      <div className="flex flex-col gap-2">
        <ul aria-label="Snapshots the next prune removes" className="m-0 flex list-none flex-col gap-1.5 p-0">
          {result.wouldRemove.map((snapshot) => (
            <li key={targetName(snapshot)} className="flex flex-col">
              <span className="font-mono wrap-break-word">
                <BreakableName text={targetName(snapshot)} />
              </span>
              <span className="type-caption text-fg-3">
                {formatTime(snapshot.createdAt)}
                {edited !== null && snapshot.dataset !== edited && ` · inherits from ${datasetPath(edited)}`} ·{" "}
                {formatSize(snapshot.usedBytes)} used
              </span>
            </li>
          ))}
        </ul>
        <span>Space freed: {formatSize(result.reclaimBytes)}</span>
      </div>
    </Alert>
  );
}

/** How many `dataset@name` the preview of `body` would remove, once it is known; for "Save and remove N". */
function usePrunedCount(poolId: string, body: PreviewRetentionBody | null): number | null {
  const preview = useRetentionPreview(poolId, body);
  return preview.data?.available === true && preview.data.wouldRemove.length > 0 ? preview.data.wouldRemove.length : null;
}

/** What the dialog edits: the Pool's policy, or a dataset's other than the root. */
export type RetentionTarget = { kind: "pool" } | { kind: "dataset"; dataset: DatasetSummary; datasets: readonly DatasetSummary[] };

export interface EditRetentionDialogProps {
  poolId: string;
  target: RetentionTarget;
  settings: RetentionSettings;
  onClose: () => void;
}

/** The datasets below `dataset` that would use its policy: those with no own policy between them and it. */
function inheritingFrom(dataset: DatasetSummary, datasets: readonly DatasetSummary[], settings: RetentionSettings): string[] {
  const hasOwn = (path: string) => settings.datasets.some((item) => item.path === path);
  return datasets
    .filter((item) => item.path.startsWith(`${dataset.path}/`))
    .filter((item) => {
      const parts = item.path.split("/");
      const depth = dataset.path.split("/").length;
      for (let end = depth + 1; end <= parts.length; end += 1) if (hasOwn(parts.slice(0, end).join("/"))) return false;
      return true;
    })
    .map((item) => item.path);
}

/**
 * Edit retention: how many days, weeks, months and years of automatic snapshots the Pool keeps, or one dataset: its
 * own counts, or its parent's (snapshots 0005). The Pool's is stored by NotLost, so it works while the Pool isn't imported.
 * Lowering the effective counts shows what the next prune would remove and makes Save a danger button, which
 * confirms the lowering.
 */
export function EditRetentionDialog({ poolId, target, settings, onClose }: EditRetentionDialogProps) {
  const dataset = target.kind === "dataset" ? target.dataset : null;
  const inherited = dataset === null ? null : inheritedRetention(dataset, settings);
  const saved = dataset === null ? settings.disk : dataset.retention.policy;
  const [mode, setMode] = useState<Mode>(dataset !== null && dataset.retention.source !== "own" ? "parent" : "own");
  const [draft, setDraft] = useState<Draft>(draftOf(saved));
  const [showErrors, setShowErrors] = useState(false);
  const savePool = useSaveRetention(poolId);
  const saveDataset = useSaveDatasetRetention(poolId);
  const save = dataset === null ? savePool : saveDataset;

  const read = readDraft(draft);
  const errors = mode === "own" ? read.errors : {};
  // The policy the dataset (or the Pool) would use after saving, and what it is now.
  const after = mode === "parent" && inherited !== null ? inherited.policy : read.policy;
  const lowered = after !== null && fields.some(({ key }) => after[key] < saved[key]);
  const ownPolicy = mode === "parent" ? null : read.policy;
  const previewBody: PreviewRetentionBody | null =
    !lowered || (mode === "own" && ownPolicy === null)
      ? null
      : dataset === null
        ? { policy: ownPolicy }
        : { dataset: dataset.name, policy: ownPolicy };
  const pruned = usePrunedCount(poolId, previewBody);

  const reset = () => {
    savePool.reset();
    saveDataset.reset();
  };
  const submit = () => {
    setShowErrors(true);
    const confirmLowering = lowered ? { confirmLowering: true } : {};
    if (dataset === null) {
      if (read.policy === null) return;
      savePool.mutate({ ...read.policy, ...confirmLowering }, { onSuccess: onClose });
      return;
    }
    if (mode === "own" && read.policy === null) return;
    saveDataset.mutate({ dataset: dataset.name, policy: ownPolicy, ...confirmLowering }, { onSuccess: onClose });
  };

  const path = dataset === null ? null : datasetPath(dataset.name);
  const inheriting = dataset === null || target.kind !== "dataset" ? [] : inheritingFrom(dataset, target.datasets, settings);
  const counts = (
    <div className="grid gap-4 sm:grid-cols-4">
      {fields.map(({ key, label }) => {
        const error = showErrors ? errors[key] : undefined;
        const count = parseCount(draft[key]);
        const was = count !== null && count < saved[key] ? `Was ${saved[key]}` : undefined;
        return (
          <Input
            key={key}
            label={label}
            type="number"
            inputMode="numeric"
            min={0}
            max={RETENTION_COUNT_MAX}
            step={1}
            value={draft[key]}
            onChange={(event) => {
              setDraft((current) => ({ ...current, [key]: event.target.value }));
              reset();
            }}
            {...(was === undefined ? {} : { hint: was })}
            {...(error === undefined ? {} : { error })}
          />
        );
      })}
    </div>
  );

  return (
    <Dialog
      title={path === null ? "Edit retention" : `Edit retention of ${path}`}
      description={
        path === null
          ? "How many automatic snapshots the pool keeps: the newest of each day, week, month and year. Datasets with no retention of their own use the same. Manual, protected and Other snapshots are always kept. The next prune, after a run that takes a snapshot, removes the others."
          : `How many automatic snapshots ${path} keeps: the newest of each day, week, month and year. Datasets below it that have no retention of their own use the same. Manual, protected and Other snapshots are always kept.`
      }
      onClose={onClose}
      width={600}
      {...(lowered ? { tone: "danger" as const } : {})}
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="edit-retention" variant={lowered ? "danger" : "primary"} loading={save.isPending}>
            {lowered && pruned !== null ? `Save and remove ${pruned}` : "Save"}
          </Button>
        </>
      }
    >
      <form
        id="edit-retention"
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {inherited === null || path === null ? (
          counts
        ) : (
          <>
            <RadioGroup
              aria-label={`Retention of ${path}`}
              value={mode}
              onChange={(value) => {
                setMode(value === "parent" ? "parent" : "own");
                reset();
              }}
              options={[
                {
                  value: "parent",
                  label: "Use the parent's",
                  description: `${inherited.from === null ? "Pool retention" : `Retention of ${inherited.from}`}: ${formatRetentionCounts(inherited.policy)}`,
                },
                {
                  value: "own",
                  label: "Its own",
                  ...(inheriting.length === 0
                    ? {}
                    : {
                        description: `Also used by ${listOfNames(inheriting)}, which ${inheriting.length === 1 ? "has none of its own" : "have none of their own"}.`,
                      }),
                },
              ]}
            />
            {mode === "own" && counts}
          </>
        )}
        {lowered && previewBody !== null && <PrunePreview poolId={poolId} body={previewBody} edited={dataset?.name ?? null} />}
        {save.isError && (
          <Alert tone="danger" title="Couldn't save the retention">
            {errorMessage(save.error)}
          </Alert>
        )}
      </form>
    </Dialog>
  );
}
