import type { DiskQueue, DiskSummary } from "@notlost/contracts";
import { Card, DescriptionList } from "@notlost/design-system";
import { Link } from "react-router";
import { DiskSpace, DiskStateBadge } from "../disks/index.ts";
import { DiskLastRunCell, DiskNextRunCell, diskPath, DiskQueueSummary } from "../sync/index.ts";
import type { OverviewDiskQueue } from "./disk-queues.ts";

const EMPTY_QUEUE: DiskQueue = { running: null, queued: [] };

function DiskCard({ disk, queue }: { readonly disk: DiskSummary; readonly queue: OverviewDiskQueue | undefined }) {
  return (
    <Card
      title={
        <Link to={diskPath(disk.id)} className="hover:underline">
          {disk.label}
        </Link>
      }
      actions={<DiskStateBadge state={disk.state} />}
    >
      <DescriptionList
        labelWidth={88}
        items={[
          { label: "Space", value: <DiskSpace disk={disk} /> },
          { label: "Queue", value: <DiskQueueSummary queue={queue ?? EMPTY_QUEUE} /> },
          { label: "Last run", value: <DiskLastRunCell diskId={disk.id} /> },
          { label: "Next run", value: <DiskNextRunCell diskId={disk.id} /> },
        ]}
      />
    </Card>
  );
}

export interface DiskCardsProps {
  disks: readonly DiskSummary[];
  /** Each disk's queue from the active runs; a disk with none is empty. */
  queues: readonly OverviewDiskQueue[];
}

/**
 * A card per disk with its state, pool space, queue, last and next run: the sources of the Disks table, so the two
 * screens agree. It reads only what the server last saw, so it never wakes a disk.
 */
export function DiskCards({ disks, queues }: DiskCardsProps) {
  const queueOf = new Map(queues.map((queue) => [queue.diskId, queue]));
  return (
    <section aria-label="Disks" className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {disks.map((disk) => (
        <DiskCard key={disk.id} disk={disk} queue={queueOf.get(disk.id)} />
      ))}
    </section>
  );
}
