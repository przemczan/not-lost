import type { DiskProblem } from "@notlost/contracts";
import { Alert, Button, Checkbox, Dialog } from "@notlost/design-system";
import { useState } from "react";
import { poolUrl } from "./disk-queries.ts";
import { errorMessage, useDiskWrite } from "./use-disk-action.ts";

/** The `pool-in-use-elsewhere` alert, with Import anyway behind a dialog that needs a tick. */
export function ImportAnyway({ poolId, problem }: { readonly poolId: string; readonly problem: DiskProblem }) {
  const [open, setOpen] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const importAnyway = useDiskWrite(() => ({ url: poolUrl(poolId, "/import-anyway"), body: { confirmed: true } }));
  const close = () => {
    setOpen(false);
    setConfirmed(false);
    importAnyway.reset();
  };
  return (
    <>
      <Alert
        tone="danger"
        title="Pool in use by another system"
        action={
          <Button variant="danger" size="sm" onClick={() => setOpen(true)}>
            Import anyway
          </Button>
        }
      >
        {problem.message}
      </Alert>
      <Dialog
        open={open}
        tone="danger"
        title="Import the pool anyway?"
        description="Importing a pool another system is using can corrupt it. This action goes to the audit log."
        onClose={close}
        actions={
          <>
            <Button variant="secondary" onClick={close}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={!confirmed}
              loading={importAnyway.isPending}
              onClick={() => importAnyway.mutate(undefined, { onSuccess: close })}
            >
              Import anyway
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Checkbox label="No other system is using this pool" checked={confirmed} onChange={setConfirmed} />
          {importAnyway.isError && (
            <Alert tone="danger" title="Couldn't import the pool">
              {errorMessage(importAnyway.error)}
            </Alert>
          )}
        </div>
      </Dialog>
    </>
  );
}
