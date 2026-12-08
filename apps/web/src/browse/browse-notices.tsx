import type { PoolDetail, SnapshotSummary } from "@notlost/contracts";
import { Alert, Button, Card, EmptyState } from "@notlost/design-system";
import { errorMessage } from "../disks/index.ts";
import { runPath, useRuns } from "../sync/index.ts";
import { formatClock, formatTime, RouterButtonLink } from "../ui/index.ts";
import { useEndBrowsing } from "./browse-queries.ts";

/** Until when the browse session keeps the pool awake: its browse lease's expiry (the latest, should there be more). */
function browseUntil(pool: PoolDetail): string | null {
  const ends = pool.leases.flatMap((lease) => (lease.kind === "browse" && lease.expiresAt !== null ? [lease.expiresAt] : []));
  return ends.toSorted().at(-1) ?? null;
}

/** The browse session alert, with End browsing. */
export function BrowseSessionAlert({ pool, onEnded }: { readonly pool: PoolDetail; readonly onEnded: () => void }) {
  const end = useEndBrowsing(pool.id);
  const until = browseUntil(pool);
  if (until === null && !end.isError) return null;
  return (
    <Alert
      tone={end.isError ? "danger" : "info"}
      title={end.isError ? "Couldn't end browsing" : "Browse session"}
      action={
        <Button variant="secondary" size="sm" loading={end.isPending} onClick={() => end.mutate(undefined, { onSuccess: onEnded })}>
          End browsing
        </Button>
      }
    >
      {end.isError ? errorMessage(end.error) : `Keeps the pool awake until ${formatClock(until)}.`}
    </Alert>
  );
}

/** A run copies to the pool while it is browsed: what is listed may change. */
export function RunInProgressAlert({ pool }: { readonly pool: PoolDetail }) {
  const running = useRuns({ poolId: pool.id, filter: "active" }).data?.runs.find((run) => run.status === "running") ?? null;
  if (running === null) return null;
  return (
    <Alert
      tone="warning"
      title="A run is in progress"
      action={
        <RouterButtonLink variant="secondary" size="sm" to={runPath(running.id)}>
          View run
        </RouterButtonLink>
      }
    >
      {`${running.jobName} copies to this pool: files may change while the run copies.`}
    </Alert>
  );
}

/** The "Snapshot view" strip: which snapshot is shown, and Back to live. */
export function SnapshotViewStrip({
  name,
  snapshot,
  onBackToLive,
}: {
  readonly name: string;
  readonly snapshot: SnapshotSummary | undefined;
  readonly onBackToLive: () => void;
}) {
  const taken = snapshot === undefined ? "" : `, taken ${formatTime(snapshot.createdAt)}`;
  return (
    <Alert
      tone="neutral"
      title="Snapshot view"
      action={
        <Button variant="secondary" size="sm" onClick={onBackToLive}>
          Back to live
        </Button>
      }
    >
      The files as they were in <span className="font-mono">{name}</span>
      {taken}. Read-only.
    </Alert>
  );
}

/** The dataset scope can't be browsed, gone or no longer a mounted filesystem (`datasetErrors`): Show the whole pool. */
export function DatasetErrorAlert({
  title,
  message,
  onWholePool,
}: {
  readonly title: string;
  readonly message: string;
  readonly onWholePool: () => void;
}) {
  return (
    <Alert
      tone="danger"
      title={title}
      action={
        <Button variant="secondary" size="sm" onClick={onWholePool}>
          Show the whole pool
        </Button>
      }
    >
      {message}
    </Alert>
  );
}

/** The session ended, by End browsing or while a request ran: browsing again opens a new one. */
export function SessionEndedCard({ onBrowseAgain }: { readonly onBrowseAgain: () => void }) {
  return (
    <Card>
      <EmptyState
        icon="circle-off"
        title="Browsing ended"
        description="The pool's disks no longer stay awake for browsing: they sleep as their sleep setting says."
        action={<Button onClick={onBrowseAgain}>Browse again</Button>}
      />
    </Card>
  );
}

export function LockedCard() {
  return (
    <Card>
      <EmptyState
        icon="lock"
        title="The pool is locked"
        description="It has encrypted datasets, which NotLost doesn't unlock: it is locked, not browsable."
      />
    </Card>
  );
}
