import { RETENTION_COUNT_MAX, type RetentionPolicy } from "@notlost/contracts";
import { Alert, Button, Dialog, Icon, Input } from "@notlost/design-system";
import { useState } from "react";
import { errorMessage, formatSize } from "../disks/index.ts";
import { formatTime } from "../ui/index.ts";
import { snapshotCount } from "./snapshot-labels.ts";
import { useRetentionPreview, useSaveRetention } from "./snapshot-queries.ts";

type Field = keyof RetentionPolicy;

const fields: readonly { key: Field; label: string; hint: string }[] = [
  { key: "days", label: "Days", hint: "The newest automatic snapshot of each of the last days." },
  { key: "weeks", label: "Weeks", hint: "The newest of each of the last weeks." },
  { key: "months", label: "Months", hint: "The newest of each of the last months." },
];

const COUNT_INVALID = `Enter a whole number from 0 to ${RETENTION_COUNT_MAX}.`;
const NOTHING_KEPT = "At least one count must be 1 or more.";

type Draft = Record<Field, string>;

function parseCount(text: string): number | null {
  if (!/^\d+$/.test(text.trim())) return null;
  const count = Number(text.trim());
  return count <= RETENTION_COUNT_MAX ? count : null;
}

/** The draft as a policy, or the field errors that keep it from being one. */
function readDraft(draft: Draft): { policy: RetentionPolicy | null; errors: Partial<Record<Field, string>> } {
  const days = parseCount(draft.days);
  const weeks = parseCount(draft.weeks);
  const months = parseCount(draft.months);
  const errors: Partial<Record<Field, string>> = {};
  if (days === null) errors.days = COUNT_INVALID;
  if (weeks === null) errors.weeks = COUNT_INVALID;
  if (months === null) errors.months = COUNT_INVALID;
  if (days === null || weeks === null || months === null) return { policy: null, errors };
  if (days + weeks + months === 0) return { policy: null, errors: { days: NOTHING_KEPT } };
  return { policy: { days, weeks, months }, errors };
}

/** What the next prune would remove under a lowered policy, and the space; while the disk is asleep, why it can't say. */
function PrunePreview({ diskId, policy }: { readonly diskId: string; readonly policy: RetentionPolicy }) {
  const preview = useRetentionPreview(diskId, policy);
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
      <Alert tone="warning" title="The disk is asleep">
        The snapshots the next prune would remove can't be listed until the disk is awake. You can still save.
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
            <li key={snapshot.name} className="flex flex-col">
              {snapshot.label === null ? null : <span>{snapshot.label}</span>}
              <span className="type-caption text-fg-3">
                <span className="font-mono">{snapshot.name}</span> · {formatTime(snapshot.createdAt)} · {formatSize(snapshot.usedBytes)}{" "}
                used
              </span>
            </li>
          ))}
        </ul>
        <span>Space freed: {formatSize(result.reclaimBytes)}</span>
      </div>
    </Alert>
  );
}

export interface EditRetentionDialogProps {
  diskId: string;
  saved: RetentionPolicy;
  onClose: () => void;
}

/**
 * Edit retention: how many days, weeks and months of automatic snapshots the disk keeps. It is stored by NotLost,
 * so it works while the disk is asleep. Lowering a count shows what the next prune would remove and makes Save a
 * danger button, which confirms the lowering.
 */
export function EditRetentionDialog({ diskId, saved, onClose }: EditRetentionDialogProps) {
  const [draft, setDraft] = useState<Draft>({ days: String(saved.days), weeks: String(saved.weeks), months: String(saved.months) });
  const [showErrors, setShowErrors] = useState(false);
  const save = useSaveRetention(diskId);
  const { policy, errors } = readDraft(draft);
  const lowered = policy !== null && fields.some(({ key }) => policy[key] < saved[key]);

  const submit = () => {
    setShowErrors(true);
    if (policy === null) return;
    save.mutate({ ...policy, ...(lowered ? { confirmLowering: true } : {}) }, { onSuccess: onClose });
  };

  return (
    <Dialog
      title="Edit retention"
      description="How many automatic snapshots the disk keeps: the newest of each day, week and month. Manual and protected snapshots are always kept. The next prune, after a run, removes the others."
      onClose={onClose}
      width={560}
      {...(lowered ? { tone: "danger" as const } : {})}
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="edit-retention" variant={lowered ? "danger" : "primary"} loading={save.isPending}>
            Save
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
        <div className="grid gap-4 sm:grid-cols-3">
          {fields.map(({ key, label, hint }) => {
            const error = showErrors ? errors[key] : undefined;
            return (
              <Input
                key={key}
                label={label}
                hint={hint}
                type="number"
                inputMode="numeric"
                min={0}
                max={RETENTION_COUNT_MAX}
                step={1}
                value={draft[key]}
                onChange={(event) => {
                  setDraft((current) => ({ ...current, [key]: event.target.value }));
                  save.reset();
                }}
                {...(error === undefined ? {} : { error })}
              />
            );
          })}
        </div>
        {lowered && <PrunePreview diskId={diskId} policy={policy} />}
        {save.isError && (
          <Alert tone="danger" title="Couldn't save the retention">
            {errorMessage(save.error)}
          </Alert>
        )}
      </form>
    </Dialog>
  );
}
