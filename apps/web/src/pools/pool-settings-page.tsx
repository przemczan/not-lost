import type { DestroyedPoolDisk, PoolDestroyBlock, PoolDetail } from "@notlost/contracts";
import { Alert, Button, Card, DescriptionList, useToast } from "@notlost/design-system";
import { useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { TypedConfirmationDialog } from "../confirmations/index.ts";
import { errorMessage, partitionLabel, poolQueryKey } from "../disks/index.ts";
import { listOfNames, RetentionSummary } from "../snapshots/index.ts";
import { diskPath } from "../sync/index.ts";
import { MISSING_VALUE } from "../ui/index.ts";
import { layoutLabels, poolPath, READ_ONLY_REASON } from "./pool-labels.ts";
import { usePool } from "./pool-layout.tsx";
import { useDestroyPool } from "./pool-queries.ts";
import type { PoolActions } from "./use-pool-actions.ts";

/** Each of the Pool's Disks as a link, with its Partition or Whole disk: "Backup A · Partition 2". */
function PoolDisks({ pool }: { readonly pool: PoolDetail }) {
  if (pool.members.length === 0) return MISSING_VALUE;
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {pool.members.map((member, index) => {
        const place = partitionLabel(member);
        return (
          <li key={member.vdevGuid ?? member.diskId ?? index}>
            {member.diskId === null ? (
              <span>{member.diskLabel ?? "Disk not added"}</span>
            ) : (
              <Link to={diskPath(member.diskId)}>{member.diskLabel ?? member.diskId}</Link>
            )}
            {place !== null && <span className="text-fg-3"> · {place}</span>}
          </li>
        );
      })}
    </ul>
  );
}

const syncJobsText = (count: number) => (count === 1 ? "1 sync job" : `${count} sync jobs`);

/**
 * Why Destroy pool is disabled, with what to do about it: Wake pool, close the Pool open read-only, or a link to the
 * Pool's Sync jobs.
 */
function DestroyBlockedReason({
  pool,
  block,
  actions,
  id,
}: {
  readonly pool: PoolDetail;
  readonly block: PoolDestroyBlock;
  readonly actions: PoolActions;
  readonly id: string;
}) {
  if (block === "asleep") {
    return (
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <p id={id} className="m-0 type-body text-fg-2">
            Wake the pool to destroy it.
          </p>
          <Button
            variant="secondary"
            size="sm"
            loading={actions.wake.isPending}
            disabled={actions.wakeBlocked}
            onClick={() => actions.wake.mutate()}
          >
            Wake pool
          </Button>
        </div>
        {actions.wake.isError && (
          <Alert tone="danger" title="Couldn't wake the pool">
            {errorMessage(actions.wake.error)}
          </Alert>
        )}
      </div>
    );
  }
  if (block === "read-only") {
    return (
      <p id={id} className="m-0 type-body text-fg-2">
        {READ_ONLY_REASON}. Close it first.
      </p>
    );
  }
  if (block === "has-jobs") {
    return (
      <p id={id} className="m-0 type-body text-fg-2">
        Delete or move its {syncJobsText(pool.destroy.jobCount)} first.{" "}
        <Link to={poolPath(pool.id, "jobs")} className="text-fg-1 underline">
          Open Sync jobs
        </Link>
      </p>
    );
  }
  return (
    <p id={id} className="m-0 type-body text-fg-2">
      A sync run is queued or running on this pool.
    </p>
  );
}

/** "Backup A has no other pool, so NotLost forgets it. Prepare a disk can use it again." for each Disk forgotten. */
function ForgottenDisks({ disks }: { readonly disks: readonly DestroyedPoolDisk[] }) {
  if (disks.length === 0) return null;
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {disks.map((disk) => (
        <li key={disk.id} className="type-body text-fg-2">
          {disk.label} has no other pool, so NotLost forgets it. Prepare a disk can use it again.
        </li>
      ))}
    </ul>
  );
}

/**
 * Destroy pool (devices 0011): what goes and which Disks NotLost forgets with it, then the typed confirmation of
 * `pool.destroy` with the Pool's name as the phrase. Afterwards the page goes to a Disk of the Pool NotLost keeps, else
 * to the Disks list.
 */
function DestroyPoolCard({ pool, actions }: { readonly pool: PoolDetail; readonly actions: PoolActions }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const reasonId = useId();
  const destroy = useDestroyPool(pool.id);
  const [open, setOpen] = useState(false);
  // What the destroy answered, read once the dialog is done.
  const forgotten = useRef<DestroyedPoolDisk[]>([]);
  const block = pool.destroy.blocked;

  const done = () => {
    const gone = forgotten.current;
    setOpen(false);
    toast.show({
      tone: "success",
      title: `Pool ${pool.name} destroyed`,
      ...(gone.length === 0 ? {} : { description: `NotLost forgot ${listOfNames(gone.map((disk) => disk.label))}.` }),
    });
    const kept = pool.members.find((member) => member.diskId !== null && !gone.some((disk) => disk.id === member.diskId))?.diskId;
    void navigate(kept === undefined || kept === null ? "/disks" : diskPath(kept));
    // Only once the page has left the Pool: asking for it again would answer 404.
    queryClient.removeQueries({ queryKey: poolQueryKey(pool.id) });
  };

  return (
    <Card title="Destroy pool" className="border-danger-border">
      <div className="flex flex-col gap-3">
        <p className="m-0 type-body text-fg-2">
          The pool goes with all its datasets, zvols and snapshots, and its retention settings. Its run history stays.
        </p>
        <ForgottenDisks disks={pool.destroy.disksForgotten} />
        <div>
          <Button
            variant="danger"
            disabled={block !== null}
            onClick={() => setOpen(true)}
            aria-describedby={block === null ? undefined : reasonId}
          >
            Destroy pool…
          </Button>
        </div>
        {block !== null && <DestroyBlockedReason pool={pool} block={block} actions={actions} id={reasonId} />}
      </div>
      {open && (
        <TypedConfirmationDialog
          request={{ operation: "pool.destroy", target: pool.name }}
          title={
            <>
              Destroy pool <span className="font-mono">{pool.name}</span>?
            </>
          }
          description="The pool goes with all its datasets, zvols and snapshots, and its retention settings. Its run history stays. This can't be undone."
          warning={
            pool.destroy.disksForgotten.length === 0 ? undefined : (
              <Alert tone="warning">
                <ForgottenDisks disks={pool.destroy.disksForgotten} />
              </Alert>
            )
          }
          action="Destroy pool"
          busyAction="Destroying…"
          noun="destroy"
          onConfirm={async (confirmation) => {
            forgotten.current = (await destroy.mutateAsync({ confirmation })).disksForgotten;
          }}
          onDone={done}
          onClose={() => setOpen(false)}
        />
      )}
    </Card>
  );
}

/** `/pools/:poolId/settings`: the Pool's identity, its retention, and Destroy pool. */
export function PoolSettingsPage() {
  const { pool, actions } = usePool();
  return (
    <div className="flex flex-col gap-4">
      <Card title="Identity" subtitle="How ZFS knows this pool. These can't be changed.">
        <DescriptionList
          items={[
            { label: "Name", value: pool.name, mono: true },
            { label: "GUID", value: pool.guid, mono: true },
            { label: "Layout", value: layoutLabels[pool.layout] },
            { label: "Disks", value: <PoolDisks pool={pool} /> },
          ]}
        />
      </Card>
      <Card title="Retention" subtitle="How many snapshots the pool keeps.">
        <RetentionSummary pool={pool} />
      </Card>
      <DestroyPoolCard pool={pool} actions={actions} />
    </div>
  );
}
