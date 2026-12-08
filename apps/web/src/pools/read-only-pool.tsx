import type { DiskProblem, PoolDetail, PoolMember, PoolReadOnly } from "@notlost/contracts";
import { Alert, Button, Dialog, Tooltip, type MenuItem } from "@notlost/design-system";
import { useState, type ReactNode } from "react";
import { AskDialog, errorMessage } from "../disks/index.ts";
import { formatTime } from "../ui/index.ts";
import { isPoolImported, READ_ONLY_REASON } from "./pool-labels.ts";
import { useOpenReadOnly } from "./pool-queries.ts";
import type { PoolActions } from "./use-pool-actions.ts";

/** The two sides of a `stale-mirror-disk` Mirror: the stale one is the member missing since, the other the one not. */
function sidesOf(pool: PoolDetail): { stale: PoolMember | undefined; other: PoolMember | undefined } {
  return {
    stale: pool.members.find((member) => member.missingSince !== null),
    other: pool.members.find((member) => member.missingSince === null),
  };
}

const nameOf = (member: PoolMember | undefined, fallback: string) => member?.diskLabel ?? fallback;

/**
 * The `stale-mirror-disk` alert, with Open read-only… while the Pool isn't imported (devices 0012). The server checks
 * the rest (the other Disk not found, nothing else holding the Pool) and its refusal shows in the dialog.
 */
export function StaleMirrorDisk({ pool, problem }: { readonly pool: PoolDetail; readonly problem: DiskProblem }) {
  const [open, setOpen] = useState(false);
  const openReadOnly = useOpenReadOnly(pool.id);
  const { stale, other } = sidesOf(pool);
  const offered = !isPoolImported(pool.state) && pool.layout === "mirror" && stale !== undefined && other !== undefined;
  const staleName = nameOf(stale, "This disk");
  const otherName = nameOf(other, "the other disk");
  const close = () => {
    setOpen(false);
    openReadOnly.reset();
  };
  return (
    <>
      <Alert
        tone="danger"
        title="Stale disk"
        action={
          offered ? (
            <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
              Open read-only…
            </Button>
          ) : null
        }
      >
        {problem.message}
      </Alert>
      <Dialog
        open={open}
        title={`Open ${staleName} read-only?`}
        description={`${staleName} missed the changes made since ${formatTime(stale?.missingSince)}: you see an older copy of the pool.`}
        onClose={close}
        actions={
          <>
            <Button variant="secondary" onClick={close}>
              Cancel
            </Button>
            <Button loading={openReadOnly.isPending} onClick={() => openReadOnly.mutate(undefined, { onSuccess: close })}>
              Open read-only
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <ul className="m-0 flex list-disc flex-col gap-1 pl-5 type-body text-fg-2">
            <li>Nothing is written to it: no runs, snapshots or scrubs. You can browse and download its files.</li>
            <li>
              Close it before you connect {otherName}, then wake the pool to bring {staleName} up to date.
            </li>
            <li>Opening it goes to the audit log.</li>
          </ul>
          {openReadOnly.isError && (
            <Alert tone="danger" title="Couldn't open the pool read-only">
              {errorMessage(openReadOnly.error)}
            </Alert>
          )}
        </div>
      </Dialog>
    </>
  );
}

/**
 * The info alert of a Pool open read-only (devices 0012): the older copy it shows and that runs wait; once the other
 * Disk is found, Close and wake, which exports the Pool (asking first while browsing) and wakes it whole.
 */
export function ReadOnlyPool({
  pool,
  readOnly,
  actions,
}: {
  readonly pool: PoolDetail;
  readonly readOnly: PoolReadOnly;
  readonly actions: PoolActions;
}) {
  const { stale, other } = sidesOf(pool);
  const staleName = nameOf(stale, "the stale disk");
  const otherName = nameOf(other, "the other disk");
  if (!readOnly.otherDiskFound) {
    return (
      <Alert tone="info" title="Opened read-only">
        An older copy from {staleName}. Runs wait until {otherName} is back.
      </Alert>
    );
  }
  const { closeAndWake, wake } = actions;
  return (
    <>
      <Alert
        tone="info"
        title={`${otherName} is connected`}
        action={
          <Button
            variant="secondary"
            size="sm"
            loading={(closeAndWake.write.isPending && closeAndWake.ask === null) || wake.isPending}
            onClick={closeAndWake.start}
          >
            Close and wake
          </Button>
        }
      >
        The pool is still open read-only from {staleName}. Close it and wake it whole: ZFS then copies the changes {staleName} missed onto
        it.
      </Alert>
      <AskDialog action={closeAndWake} verb="close" outcome="closes the pool and wakes it" whose="this pool's" />
    </>
  );
}

/** A write's button on a Pool's tab, disabled while the Pool is open read-only: the reason is its Tooltip. */
export function ReadOnlyTooltip({ readOnly, children }: { readonly readOnly: boolean; readonly children: ReactNode }) {
  return readOnly ? <Tooltip content={READ_ONLY_REASON}>{children}</Tooltip> : children;
}

/**
 * A row menu while the Pool is open read-only: the reason as its heading, every item disabled except those in `reads`,
 * which only read, such as Properties.
 */
export function readOnlyMenu(items: MenuItem[], readOnly: boolean, reads: readonly MenuItem[] = []): MenuItem[] {
  if (!readOnly) return items;
  const stays = (item: MenuItem) => item.divider === true || item.heading !== undefined || reads.includes(item);
  return [{ heading: READ_ONLY_REASON }, ...items.map((item) => (stays(item) ? item : { ...item, disabled: true }))];
}
