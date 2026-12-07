import type { DiskQueue, DiskSummary } from "@notlost/contracts";
import { Card, DescriptionList } from "@notlost/design-system";
import { Link } from "react-router";
import { DiskHealthBadge, DiskHealthIcon, DiskSpace, DiskStateBadge } from "../disks/index.ts";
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
      actions={
        <span className="inline-flex items-center gap-1">
          <DiskStateBadge state={disk.state} />
          <DiskHealthIcon health={disk.state.health} diskLabel={disk.label} asleep={disk.state.power === "asleep"} />
        </span>
      }
    >
      <DescriptionList
        labelWidth={88}
        items={[
          { label: "Space", value: <DiskSpace disk={disk} /> },
          { label: "Health", value: <DiskHealthBadge health={disk.state.health} /> },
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
 * A card per disk with its state, health, pool space, queue, last and next run: the sources of the Disks table, so the two
 * screens agree. It reads only what the server last saw, so it never wakes a disk.
 */
export function DiskCards({ disks, queues }: DiskCardsProps) {
  const queueOf = new Map(queues.map((queue) => [queue.diskId, queue]));
  return (
    <section aria-label="Disks" className="flex flex-col gap-4">
      {disks.map((disk) => (
        <DiskCard key={disk.id} disk={disk} queue={queueOf.get(disk.id)} />
      ))}
    </section>
  );
}
