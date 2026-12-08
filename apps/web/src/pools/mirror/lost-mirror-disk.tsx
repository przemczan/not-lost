import type { PoolSummary } from "@notlost/contracts";
import { Alert, Button, Dialog } from "@notlost/design-system";
import { useState } from "react";
import { useNavigate } from "react-router";
import { poolUrl, useDiskWrite } from "../../disks/index.ts";
import { lostErrorText, mirrorDiskPath } from "./mirror-labels.ts";
import { useMarkMirrorDiskLost } from "./mirror-queries.ts";

/** The member of a `pool-incomplete` Mirror whose Disk was never added, by its vdev GUID; null when it isn't known. */
export function lostMemberOf(pool: Pick<PoolSummary, "members">): string | null {
  return pool.members.find((member) => member.diskId === null && member.vdevGuid !== null)?.vdevGuid ?? null;
}

/**
 * "Add a new mirror disk" for a Mirror whose other disk isn't added (`pool-incomplete`): asks first, as anything newer
 * on that disk is lost, then marks it missing, wakes the Pool and goes on to Replace it. Nothing when its vdev GUID
 * isn't known.
 */
export function LostMirrorDisk({ pool }: { readonly pool: Pick<PoolSummary, "id" | "name" | "members"> }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const lost = useMarkMirrorDiskLost(pool.id);
  const wake = useDiskWrite(() => ({ url: poolUrl(pool.id, "/wake") }));
  const member = lostMemberOf(pool);
  if (member === null) return null;

  const confirm = () =>
    lost.mutate(member, {
      onSuccess: () => {
        // The Replace page waits for the wake, and offers it again should it fail.
        wake.mutate();
        setOpen(false);
        void navigate(mirrorDiskPath(pool.id, "replace", member));
      },
    });

  return (
    <>
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
        Add a new mirror disk
      </Button>
      {open && (
        <Dialog
          tone="danger"
          title={`${pool.name}'s other disk is lost`}
          description="If the other disk holds anything newer than this one, it is lost. NotLost will treat that disk as missing: wake the pool, then replace it."
          onClose={() => {
            setOpen(false);
            lost.reset();
          }}
          actions={
            <>
              <Button
                variant="secondary"
                onClick={() => {
                  setOpen(false);
                  lost.reset();
                }}
              >
                Cancel
              </Button>
              <Button variant="danger" loading={lost.isPending} onClick={confirm}>
                Treat it as lost
              </Button>
            </>
          }
        >
          {lost.isError && (
            <Alert tone="danger" title="Couldn't mark the disk lost">
              {lostErrorText(lost.error)}
            </Alert>
          )}
        </Dialog>
      )}
    </>
  );
}
