import type { PoolDetail } from "@notlost/contracts";
import { Alert, Button, Card, EmptyState } from "@notlost/design-system";
import { errorMessage } from "../disks/index.ts";
import type { PoolActions } from "./use-pool-actions.ts";

export interface PoolNotImportedCardProps {
  readonly pool: PoolDetail;
  readonly actions: PoolActions;
  /** What the tab reads: "datasets", "zvols", "snapshots" or "files". */
  readonly what: string;
}

/** Not imported: the tab needs the Pool, and opening a tab never wakes it (screens.md › States shared by every screen). */
export function PoolNotImportedCard({ pool, actions, what }: PoolNotImportedCardProps) {
  return (
    <Card>
      <EmptyState
        icon="hard-drive"
        title={`Wake the pool to list its ${what}`}
        description={`${pool.name} isn't imported, so its ${what} can't be read.`}
        action={
          <>
            <Button loading={actions.wake.isPending} disabled={actions.wakeBlocked} onClick={() => actions.wake.mutate()}>
              Wake pool
            </Button>
            {actions.wake.isError && (
              <Alert tone="danger" title="Couldn't wake the pool">
                {errorMessage(actions.wake.error)}
              </Alert>
            )}
          </>
        }
      />
    </Card>
  );
}
