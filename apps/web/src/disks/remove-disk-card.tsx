import { removeDiskRoute, type DiskDetail, type DiskRemoveBlock, type DiskRemoveView } from "@notlost/contracts";
import { Alert, Button, Card, Dialog, useToast } from "@notlost/design-system";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { sendJsonFor } from "../fetch-json.ts";
import { poolPath } from "../pools/index.ts";
import { listOfNames } from "../snapshots/index.ts";
import { runsQueryKey } from "../sync/index.ts";
import { diskUrl, disksQueryKey, forgetDisk } from "./disk-queries.ts";
import { errorMessage } from "./use-disk-action.ts";

const syncJobsText = (count: number) => (count === 1 ? "1 sync job" : `${count} sync jobs`);

/** Why Remove disk is disabled, for each block except the two that name Pools. */
const BLOCK_REASONS: Record<Exclude<DiskRemoveBlock, "has-jobs" | "side-unknown">, string> = {
  "run-active": "A sync run is queued or running on a pool on this disk.",
  "scrub-running": "A scrub is checking a pool on this disk. Stop it first.",
  resilvering: "A pool on this disk is copying data back onto a returned disk. Wait until it is done.",
  "read-only": "A pool on this disk is open read-only. Close it first.",
  "last-good-side": "This disk holds the only up-to-date side of a mirrored pool, so the pool would have no disk to wake from.",
  busy: "A mirror disk is being added or replaced on a pool on this disk. Finish or leave it first.",
};

function BlockedReason({ remove, block, id }: { readonly remove: DiskRemoveView; readonly block: DiskRemoveBlock; readonly id: string }) {
  let reason: ReactNode;
  if (block === "has-jobs") {
    const withJobs = remove.poolsRemoved.filter((pool) => pool.jobCount > 0);
    reason = (
      <>
        Delete or move the {syncJobsText(remove.jobCount)} of{" "}
        {withJobs.map((pool, index) => (
          <span key={pool.id}>
            {index > 0 && (index === withJobs.length - 1 ? " and " : ", ")}
            <Link to={poolPath(pool.id, "jobs")} className="text-fg-1 underline">
              {pool.name}
            </Link>
          </span>
        ))}{" "}
        first.
      </>
    );
  } else if (block === "side-unknown") {
    reason = `Wake ${listOfNames(remove.poolsKept.filter((pool) => pool.sideUnknown).map((pool) => pool.name))} once first, so NotLost knows its side on this disk.`;
  } else {
    reason = BLOCK_REASONS[block];
  }
  return (
    <p id={id} className="m-0 type-body text-fg-2">
      {reason}
    </p>
  );
}

function NameList({ title, names, note }: { readonly title: string; readonly names: readonly string[]; readonly note?: string }) {
  if (names.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <h3 className="m-0 type-label text-fg-1">{title}</h3>
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {names.map((name) => (
          <li key={name} className="type-body text-fg-2">
            <span className="font-mono">{name}</span>
            {note !== undefined && ` ${note}`}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Remove disk (devices 0013): NotLost forgets the Disk and the Pools only on it; its data stays on the disk. It lives
 * here rather than in disk-queries.ts, which the disks module exports and the sync module imports, so reading the runs'
 * query key from sync makes no import cycle.
 */
function useRemoveDisk(diskId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => sendJsonFor(removeDiskRoute.response, "POST", diskUrl(diskId, "/remove")),
    onSuccess: () => {
      forgetDisk(queryClient, diskId);
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: disksQueryKey }),
        queryClient.invalidateQueries({ queryKey: runsQueryKey }),
      ]);
    },
  });
}

/**
 * Remove disk (devices 0013): NotLost forgets the Disk without touching its data. A plain confirmation lists the Pools
 * that go from NotLost with their retention and the Mirrors that stay degraded. Afterwards the page goes to the Disks list.
 */
export function RemoveDiskCard({ disk }: { readonly disk: DiskDetail }) {
  const navigate = useNavigate();
  const toast = useToast();
  const reasonId = useId();
  const remove = useRemoveDisk(disk.id);
  const [open, setOpen] = useState(false);
  const view = disk.remove;
  const block = view.blocked;

  const close = () => {
    setOpen(false);
    remove.reset();
  };
  const confirm = () =>
    remove.mutate(undefined, {
      onSuccess: () => {
        setOpen(false);
        toast.show({ tone: "success", title: `Disk ${disk.label} removed` });
        void navigate("/disks");
      },
    });

  return (
    <Card title="Remove disk" className="border-danger-border">
      <div className="flex flex-col gap-3">
        <p className="m-0 type-body text-fg-2">
          NotLost forgets this disk. Nothing on the disk is wiped: its pools are exported and their data stays. You can prepare the disk or
          add it back afterwards.
        </p>
        <div>
          <Button
            variant="danger"
            disabled={block !== null}
            onClick={() => setOpen(true)}
            aria-describedby={block === null ? undefined : reasonId}
          >
            Remove disk…
          </Button>
        </div>
        {block !== null && <BlockedReason remove={view} block={block} id={reasonId} />}
      </div>
      <Dialog
        open={open}
        tone="danger"
        title={
          <>
            Remove disk <span className="font-mono">{disk.label}</span>?
          </>
        }
        description="NotLost forgets the disk. Its data stays on it, untouched."
        onClose={close}
        actions={
          <>
            <Button variant="secondary" onClick={close}>
              Cancel
            </Button>
            <Button variant="danger" loading={remove.isPending} onClick={confirm}>
              Remove disk
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <NameList title="Pools removed from NotLost" names={view.poolsRemoved.map((pool) => pool.name)} />
          <NameList title="Mirrors kept, degraded" names={view.poolsKept.map((pool) => pool.name)} note="wakes from its other disk" />
          {view.poolsRemoved.length > 0 && (
            <p className="m-0 type-body text-fg-2">
              The removed pools' retention (snapshot settings) goes with them; their data stays on the disk.
            </p>
          )}
          {remove.isError && (
            <Alert tone="danger" title="Couldn't remove the disk">
              {errorMessage(remove.error)}
            </Alert>
          )}
        </div>
      </Dialog>
    </Card>
  );
}
