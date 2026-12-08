import type { DiskDetail, SnapshotSummary } from "@notlost/contracts";
import { Alert, Button, Card, EmptyState } from "@notlost/design-system";
import { diskPoolId, errorMessage } from "../disks/index.ts";
import { runPath, useDiskQueue } from "../sync/index.ts";
import { formatClock, formatTime, RouterButtonLink } from "../ui/index.ts";
import { useEndBrowsing } from "./browse-queries.ts";

/** Until when the browse session keeps the disk awake: its browse lease's expiry (the latest, should there be more). */
function browseUntil(disk: DiskDetail): string | null {
  const ends = disk.state.leases.flatMap((lease) => (lease.kind === "browse" && lease.expiresAt !== null ? [lease.expiresAt] : []));
  return ends.toSorted().at(-1) ?? null;
}

/** The browse session alert, with End browsing. */
export function BrowseSessionAlert({ disk, onEnded }: { readonly disk: DiskDetail; readonly onEnded: () => void }) {
  const end = useEndBrowsing(diskPoolId(disk) ?? "");
  const until = browseUntil(disk);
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
      {end.isError ? errorMessage(end.error) : `Keeps the disk awake until ${formatClock(until)}.`}
    </Alert>
  );
}

/** A run copies to the disk while it is browsed: what is listed may change. */
export function RunInProgressAlert({ diskId }: { readonly diskId: string }) {
  const running = useDiskQueue(diskId).data?.running ?? null;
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
      {`${running.jobName} copies to this disk: files may change while the run copies.`}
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

/** The dataset scope can't be browsed, gone or no longer a mounted filesystem (`datasetErrors`): Show the whole disk. */
export function DatasetErrorAlert({
  title,
  message,
  onWholeDisk,
}: {
  readonly title: string;
  readonly message: string;
  readonly onWholeDisk: () => void;
}) {
  return (
    <Alert
      tone="danger"
      title={title}
      action={
        <Button variant="secondary" size="sm" onClick={onWholeDisk}>
          Show the whole disk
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
        description="The disk no longer stays awake for browsing: it sleeps as its sleep setting says."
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
        title="The disk is locked"
        description="It has encrypted datasets, which NotLost doesn't unlock: it is locked, not browsable."
      />
    </Card>
  );
}
