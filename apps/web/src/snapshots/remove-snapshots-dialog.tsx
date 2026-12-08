import type { ActionResult, SnapshotSummary } from "@notlost/contracts";
import { Alert, Button, Checkbox, Dialog, Icon } from "@notlost/design-system";
import { useEffect, useState } from "react";
import { errorMessage, formatSize } from "../disks/index.ts";
import { formatTime } from "../ui/index.ts";
import { BreakableName } from "./breakable-name.tsx";
import { datasetCount, datasetPath, kindLabels, listOfNames, refusalText, snapshotCount, targetName } from "./snapshot-labels.ts";
import { usePreviewRemoval, useRemoveSnapshots } from "./snapshot-queries.ts";

export interface RemoveSnapshotsDialogProps {
  poolId: string;
  /** The scope's dataset; null for the whole disk, where a name goes from every dataset that holds it. */
  dataset: string | null;
  /** The selected snapshots, by name. */
  names: string[];
  /** The listed snapshots, to show their kind, time and datasets. */
  snapshots: readonly SnapshotSummary[];
  /** Called with the names that are gone, once every removal succeeded or the dialog closes after one. */
  onRemoved: (names: string[]) => void;
  onClose: () => void;
}

/** The names whose every `dataset@name` went. */
function removedNames(results: readonly ActionResult[]): string[] {
  const names = [...new Set(results.map((result) => result.name))];
  return names.filter((name) => results.every((result) => result.name !== name || result.ok));
}

/** One line per `dataset@name`: its full mono name, then its kind and time, or why it can't go. */
function TargetLine({
  target,
  snapshots,
  detail,
  size,
}: {
  readonly target: { readonly dataset: string; readonly name: string };
  readonly snapshots: readonly SnapshotSummary[];
  readonly detail?: string;
  readonly size?: number;
}) {
  const snapshot = snapshots.find((item) => item.name === target.name);
  const about = snapshot === undefined ? null : `${kindLabels[snapshot.kind]} · ${formatTime(snapshot.createdAt)}`;
  return (
    <li className="flex items-start justify-between gap-3">
      <span className="flex min-w-0 flex-col">
        <span className="type-body font-mono wrap-break-word text-fg-1">
          <BreakableName text={targetName(target)} />
        </span>
        {about !== null && <span className="type-caption text-fg-3">{about}</span>}
        {detail !== undefined && <span className="type-body-sm text-fg-2">{detail}</span>}
      </span>
      {size !== undefined && <span className="type-caption whitespace-nowrap text-fg-3">{formatSize(size)}</span>}
    </li>
  );
}

/**
 * Remove snapshots: the dry run on open lists each `dataset@name` that would go, what is refused and why, and the real
 * space freed; "Remove snapshots" then removes the removable ones. Other snapshots in the selection are named, and the
 * removal waits for a tick that sends `confirmOther` (snapshots 0005). Failures show per target with ZFS's message.
 */
export function RemoveSnapshotsDialog({ poolId, dataset, names: selected, snapshots, onRemoved, onClose }: RemoveSnapshotsDialogProps) {
  const [names, setNames] = useState(selected);
  const [othersConfirmed, setOthersConfirmed] = useState(false);
  const preview = usePreviewRemoval(poolId);
  const remove = useRemoveSnapshots(poolId);
  const [results, setResults] = useState<ActionResult[] | null>(null);
  const check = preview.mutate;
  const scope = dataset === null ? {} : { dataset };

  useEffect(() => check({ ...(dataset === null ? {} : { dataset }), names }), [check, dataset, names]);

  const plan = preview.data;
  const removable = [...new Set(plan?.removable.map((item) => item.name) ?? [])];
  const others = plan?.others.filter((name) => removable.includes(name)) ?? [];
  const failed = results?.filter((result) => !result.ok) ?? [];
  const removed = results === null ? [] : removedNames(results);
  const where =
    dataset === null
      ? datasetCount(new Set(snapshots.filter((snapshot) => names.includes(snapshot.name)).flatMap((snapshot) => snapshot.datasets)).size)
      : datasetPath(dataset);

  const close = () => {
    if (removed.length > 0) onRemoved(removed);
    onClose();
  };
  const confirm = () =>
    remove.mutate(
      { ...scope, names: removable, ...(others.length > 0 ? { confirmOther: true } : {}) },
      {
        onSuccess: ({ results: answered }) => {
          if (answered.every((result) => result.ok)) {
            onRemoved(removedNames(answered));
            onClose();
          } else setResults(answered);
        },
      },
    );
  const tryAgain = () => {
    if (removed.length > 0) onRemoved(removed);
    setResults(null);
    setOthersConfirmed(false);
    remove.reset();
    setNames([...new Set(failed.map((result) => result.name))]);
  };

  if (results !== null) {
    return (
      <Dialog
        tone="danger"
        title="Remove snapshots"
        onClose={close}
        actions={
          <>
            <Button variant="secondary" onClick={close}>
              Close
            </Button>
            <Button onClick={tryAgain}>Try again</Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Alert tone="danger" title={`Couldn't remove ${snapshotCount(failed.length)}`}>
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {failed.map((result) => (
                <TargetLine
                  key={targetName(result)}
                  target={result}
                  snapshots={snapshots}
                  detail={result.message ?? "ZFS gave no reason."}
                />
              ))}
            </ul>
          </Alert>
          {removed.length > 0 && (
            <p className="m-0 type-body text-fg-2">
              Removed {snapshotCount(removed.length)}: {removed.join(", ")}.
            </p>
          )}
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      tone="danger"
      title={`Remove ${snapshotCount(names.length)} from ${where}?`}
      description="Removed snapshots can't be brought back. This action is recorded in the audit log."
      onClose={onClose}
      width={600}
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            disabled={removable.length === 0 || (others.length > 0 && !othersConfirmed)}
            loading={remove.isPending}
            onClick={confirm}
          >
            Remove snapshots
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {preview.isPending && (
          <output className="flex items-center gap-2 type-body text-fg-2">
            <Icon name="loader-circle" className="animate-spin" />
            <span>Checking what would be removed…</span>
          </output>
        )}
        {preview.isError && (
          <Alert
            tone="danger"
            title="Couldn't check what would be removed"
            action={
              <Button variant="secondary" size="sm" onClick={() => check({ ...scope, names })}>
                Try again
              </Button>
            }
          >
            {errorMessage(preview.error)}
          </Alert>
        )}
        {plan !== undefined && (
          <>
            {plan.removable.length > 0 && (
              <section aria-label="Snapshots to remove" className="flex flex-col gap-2">
                <h3 className="m-0 type-label text-fg-1">{`Removes ${snapshotCount(plan.removable.length)}`}</h3>
                <ul className="m-0 flex list-none flex-col gap-2 p-0">
                  {plan.removable.map((item) => (
                    <TargetLine key={targetName(item)} target={item} snapshots={snapshots} size={item.reclaimBytes} />
                  ))}
                </ul>
                <p className="m-0 type-body text-fg-1">Space freed: {formatSize(plan.totalReclaimBytes)}</p>
              </section>
            )}
            {plan.refused.length > 0 && (
              <section aria-label="Snapshots that can't be removed" className="flex flex-col gap-2">
                <h3 className="m-0 type-label text-fg-1">{`Can't remove ${snapshotCount(plan.refused.length)}`}</h3>
                {dataset === null && (
                  <p className="m-0 type-body-sm text-fg-2">
                    On the whole disk a name goes from all its datasets or none. Remove it dataset by dataset.
                  </p>
                )}
                <ul className="m-0 flex list-none flex-col gap-2 p-0">
                  {plan.refused.map((item) => (
                    <TargetLine
                      key={targetName(item)}
                      target={item}
                      snapshots={snapshots}
                      detail={refusalText(item.reason, item.message)}
                    />
                  ))}
                </ul>
              </section>
            )}
            {others.length > 0 && (
              <>
                <Alert
                  tone="warning"
                  title={others.length === 1 ? "1 of them was not made by NotLost" : `${others.length} of them were not made by NotLost`}
                >
                  <span className="font-mono">{listOfNames(others)}</span> {others.length === 1 ? "was" : "were"} made by another tool, such
                  as sanoid, which may rely on {others.length === 1 ? "it" : "them"}.
                </Alert>
                <Checkbox
                  label="Remove snapshots NotLost didn't make"
                  description={`Needed to remove the ${others.length === 1 ? "Other snapshot" : `${others.length} Other snapshots`} above.`}
                  checked={othersConfirmed}
                  onChange={setOthersConfirmed}
                />
              </>
            )}
          </>
        )}
        {remove.isError && (
          <Alert tone="danger" title="Couldn't remove the snapshots">
            {errorMessage(remove.error)}
          </Alert>
        )}
      </div>
    </Dialog>
  );
}
