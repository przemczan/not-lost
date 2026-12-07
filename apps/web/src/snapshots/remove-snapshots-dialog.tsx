import type { ActionResult, SnapshotSummary } from "@notlost/contracts";
import { Alert, Button, Dialog, Icon } from "@notlost/design-system";
import { useEffect, useState } from "react";
import { errorMessage, formatSize } from "../disks/index.ts";
import { refusalText, snapshotCount, snapshotTitle } from "./snapshot-labels.ts";
import { usePreviewRemoval, useRemoveSnapshots } from "./snapshot-queries.ts";

export interface RemoveSnapshotsDialogProps {
  diskId: string;
  /** The selected snapshots, by name. */
  names: string[];
  /** The listed snapshots, to show their labels. */
  snapshots: readonly SnapshotSummary[];
  /** Called with the names that are gone, once every removal succeeded or the dialog closes after one. */
  onRemoved: (names: string[]) => void;
  onClose: () => void;
}

/** One line per snapshot: its label (or name) and, under a label, its mono name. */
function SnapshotLine({ name, snapshots, detail }: { name: string; snapshots: readonly SnapshotSummary[]; detail?: string }) {
  const snapshot = snapshots.find((item) => item.name === name);
  const title = snapshot === undefined ? name : snapshotTitle(snapshot);
  return (
    <li className="flex flex-col">
      <span className="type-body text-fg-1">{title}</span>
      {title !== name && <span className="type-caption font-mono text-fg-3">{name}</span>}
      {detail !== undefined && <span className="type-body-sm text-fg-2">{detail}</span>}
    </li>
  );
}

/**
 * Remove snapshots: the dry run on open lists what would go, what is refused and why, and the real space freed;
 * "Remove snapshots" then removes the removable ones. Failures show per snapshot with ZFS's message.
 */
export function RemoveSnapshotsDialog({ diskId, names: selected, snapshots, onRemoved, onClose }: RemoveSnapshotsDialogProps) {
  const [names, setNames] = useState(selected);
  const preview = usePreviewRemoval(diskId);
  const remove = useRemoveSnapshots(diskId);
  const [results, setResults] = useState<ActionResult[] | null>(null);
  const check = preview.mutate;

  useEffect(() => check(names), [check, names]);

  const plan = preview.data;
  const removable = plan?.removable.map((item) => item.name) ?? [];
  const failed = results?.filter((result) => !result.ok) ?? [];
  const removed = results?.filter((result) => result.ok).map((result) => result.name) ?? [];

  const close = () => {
    if (removed.length > 0) onRemoved(removed);
    onClose();
  };
  const confirm = () =>
    remove.mutate(removable, {
      onSuccess: ({ results: answered }) => {
        if (answered.every((result) => result.ok)) {
          onRemoved(answered.map((result) => result.name));
          onClose();
        } else setResults(answered);
      },
    });
  const tryAgain = () => {
    if (removed.length > 0) onRemoved(removed);
    setResults(null);
    remove.reset();
    setNames(failed.map((result) => result.name));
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
                <SnapshotLine key={result.name} name={result.name} snapshots={snapshots} detail={result.message ?? "ZFS gave no reason."} />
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
      title="Remove snapshots?"
      description="Removed snapshots can't be brought back. This action is recorded in the audit log."
      onClose={onClose}
      width={560}
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" disabled={removable.length === 0} loading={remove.isPending} onClick={confirm}>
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
              <Button variant="secondary" size="sm" onClick={() => check(names)}>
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
                    <SnapshotLine key={item.name} name={item.name} snapshots={snapshots} />
                  ))}
                </ul>
                <p className="m-0 type-body text-fg-1">Space freed: {formatSize(plan.totalReclaimBytes)}</p>
              </section>
            )}
            {plan.refused.length > 0 && (
              <section aria-label="Snapshots that can't be removed" className="flex flex-col gap-2">
                <h3 className="m-0 type-label text-fg-1">{`Can't remove ${snapshotCount(plan.refused.length)}`}</h3>
                <ul className="m-0 flex list-none flex-col gap-2 p-0">
                  {plan.refused.map((item) => (
                    <SnapshotLine key={item.name} name={item.name} snapshots={snapshots} detail={refusalText(item.reason, item.message)} />
                  ))}
                </ul>
              </section>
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
