import type { PoolDetail } from "@notlost/contracts";
import { Alert, Button, Card, EmptyState } from "@notlost/design-system";
import { errorMessage } from "../disks/index.ts";
import type { PoolActions } from "../pools/index.ts";

export interface WakeToListProps {
  readonly pool: PoolDetail;
  readonly actions: PoolActions;
  /** What the tab lists: "datasets" or "zvols". */
  readonly what: string;
}

/** Not imported: listing the Pool's datasets or zvols needs the Pool, and opening the page never wakes it. */
export function WakeToList({ pool, actions, what }: WakeToListProps) {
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
