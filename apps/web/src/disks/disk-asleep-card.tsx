import type { DiskDetail } from "@notlost/contracts";
import { Alert, Button, Card, EmptyState } from "@notlost/design-system";
import { diskUrl } from "./disk-queries.ts";
import { errorMessage, useDiskWrite } from "./use-disk-action.ts";

/** A screen that needs the disk awake says so and offers Wake disk. Opening a screen never wakes a disk. */
export function DiskAsleepCard({ disk, what }: { readonly disk: DiskDetail; readonly what: string }) {
  const wake = useDiskWrite(() => ({ url: diskUrl(disk.id, "/wake") }));
  return (
    <Card>
      <EmptyState
        icon="hard-drive"
        title="The disk is asleep"
        description={`Wake ${disk.label} to ${what}.`}
        action={
          <>
            <Button loading={wake.isPending} onClick={() => wake.mutate()}>
              Wake disk
            </Button>
            {wake.isError && (
              <Alert tone="danger" title="Couldn't wake the disk">
                {errorMessage(wake.error)}
              </Alert>
            )}
          </>
        }
      />
    </Card>
  );
}
