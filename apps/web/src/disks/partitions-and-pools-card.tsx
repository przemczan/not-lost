import type { DiskDetail, DiskLayout, DiskLayoutUnreadReason, PoolSummary } from "@notlost/contracts";
import {
  Button,
  Card,
  CategorySwatch,
  categoryOfPartition,
  DataTable,
  DiskLayoutBar,
  QuotaMeter,
  type DataTableColumn,
  type DiskLayoutSegment,
  type DiskLayoutSegmentColour,
} from "@notlost/design-system";
import { useId } from "react";
import type * as React from "react";
import { Link } from "react-router";
import { poolLayoutLine, poolPath, PoolStateBadge } from "../pools/index.ts";
import { MISSING_VALUE, RouterButtonLink } from "../ui/index.ts";
import { addPoolDisabledTexts } from "./add-pool/add-pool-labels.ts";
import { addPoolPath } from "./disk-paths.ts";
import { useDiskLayoutQuery } from "./disk-queries.ts";
import { formatSize } from "./format-bytes.ts";

/** Free space under this isn't drawn: it is the partition table's own room and alignment, not space to use. */
const SMALLEST_FREE_BYTES = 16 * 1024 * 1024;

/** A row of the card: a Partition, or the Whole disk, with its size when the layout was read and the Pool on it. */
interface PlaceRow {
  readonly key: string;
  /** Null for the Whole disk. */
  readonly partitionNumber: number | null;
  readonly sizeBytes: number | null;
  readonly pool: PoolSummary | null;
}

const unreadCaptions: Readonly<Record<DiskLayoutUnreadReason, string>> = {
  asleep: "Sizes are read when the disk wakes.",
  "not-found": "The disk isn't plugged in, so its sizes can't be read.",
  unreadable: "The disk's partitions couldn't be read.",
};

/** The unreadable caption with the helper's reason, ended with a full stop whether or not the reason has one. */
function unreadableWithReason(message: string): string {
  const reason = message.trim();
  return `The disk's partitions couldn't be read: ${reason}${reason.endsWith(".") ? "" : "."}`;
}

const placeName = (row: PlaceRow): string => (row.partitionNumber === null ? "Whole disk" : `Partition ${row.partitionNumber}`);

const colourOf = (row: PlaceRow): DiskLayoutSegmentColour => categoryOfPartition(row.partitionNumber ?? 1);

/** Where the Pool's member on this Disk is, as stored: its Partition's number, or null for the Whole disk or until a wake reads it. */
function storedPartitionOf(pool: PoolSummary, diskId: string): number | null {
  return pool.members.find((member) => member.diskId === diskId)?.partitionNumber ?? null;
}

/** The Pools as stored, each with its Partition, Whole disk ones first: what the card shows until the layout is read. */
function storedRows(disk: DiskDetail): PlaceRow[] {
  return disk.pools
    .map((pool) => ({ key: pool.id, partitionNumber: storedPartitionOf(pool, disk.id), sizeBytes: null, pool }))
    .toSorted((first, second) => (first.partitionNumber ?? 0) - (second.partitionNumber ?? 0));
}

/** The partitions read from the host, each with its Pool; a stored Pool none of them holds is kept, without a size. */
function readRows(disk: DiskDetail, layout: Extract<DiskLayout, { read: true }>): PlaceRow[] {
  const poolOf = (poolId: string | null) => disk.pools.find((pool) => pool.id === poolId) ?? null;
  const rows: PlaceRow[] =
    layout.wholeDiskPoolId === null
      ? layout.partitions.map((partition) => ({
          key: `p${partition.number}`,
          partitionNumber: partition.number,
          sizeBytes: partition.sizeBytes,
          pool: poolOf(partition.poolId),
        }))
      : [{ key: "whole", partitionNumber: null, sizeBytes: layout.sizeBytes, pool: poolOf(layout.wholeDiskPoolId) }];
  const shown = new Set(rows.map((row) => row.pool?.id));
  const unplaced = storedRows(disk).filter((row) => !shown.has(row.pool?.id));
  return [...rows, ...unplaced];
}

function PoolLink({ pool }: { readonly pool: PoolSummary }) {
  return (
    <Link to={poolPath(pool.id)} className="type-mono text-fg-1 hover:underline">
      {pool.name}
    </Link>
  );
}

/** The bar's segments: each partition read, in its colour with its Pool, then free space when there is some. */
function layoutSegments(rows: readonly PlaceRow[], diskBytes: number): DiskLayoutSegment[] {
  const placed = rows.flatMap((row) =>
    row.sizeBytes === null
      ? []
      : [
          {
            key: row.key,
            name: placeName(row),
            sizeBytes: row.sizeBytes,
            category: colourOf(row),
            detail: row.pool === null ? "No pool" : <PoolLink pool={row.pool} />,
          },
        ],
  );
  const freeBytes = diskBytes - placed.reduce((sum, segment) => sum + segment.sizeBytes, 0);
  return freeBytes < SMALLEST_FREE_BYTES ? placed : [...placed, { key: "free", name: "Free", sizeBytes: freeBytes, category: "free" }];
}

const columns: DataTableColumn<PlaceRow>[] = [
  {
    key: "partition",
    header: "Partition",
    render: (row) => (
      <span className="inline-flex items-center gap-2">
        <CategorySwatch category={colourOf(row)} />
        {placeName(row)}
      </span>
    ),
  },
  {
    key: "size",
    header: "Size",
    align: "right",
    render: (row) => <span className="tabular-nums">{formatSize(row.sizeBytes)}</span>,
  },
  {
    key: "pool",
    header: "Pool",
    render: (row) => (row.pool === null ? <span className="text-fg-3">No pool</span> : <PoolLink pool={row.pool} />),
  },
  { key: "layout", header: "Layout", render: (row) => (row.pool === null ? MISSING_VALUE : poolLayoutLine(row.pool)) },
  { key: "state", header: "State", render: (row) => (row.pool === null ? MISSING_VALUE : <PoolStateBadge pool={row.pool} />) },
  {
    key: "space",
    header: "Space",
    render: ({ pool }) =>
      pool === null || pool.space === null || pool.space.sizeBytes <= 0 ? (
        MISSING_VALUE
      ) : (
        <QuotaMeter label={`Space of ${pool.name}`} usedBytes={pool.space.allocatedBytes} limitBytes={pool.space.sizeBytes} />
      ),
  },
  {
    key: "open",
    header: <span className="sr-only">Open</span>,
    align: "right",
    render: ({ pool }) =>
      pool === null ? null : (
        <Link to={poolPath(pool.id)} aria-label={`Open pool ${pool.name}`} className="type-label text-fg-1 underline">
          Open pool
        </Link>
      ),
  },
];

/** The caption under the table while the layout isn't read; null once it is, or while it is being read. */
function unreadCaption(disk: DiskDetail, layout: DiskLayout | undefined, failed: boolean): string | null {
  if (layout?.read === false) return layout.message === null ? unreadCaptions[layout.reason] : unreadableWithReason(layout.message);
  if (failed) return unreadCaptions.unreadable;
  if (disk.state.power === "not-found") return unreadCaptions["not-found"];
  if (disk.state.power !== "awake") return unreadCaptions.asleep;
  return null;
}

/**
 * Add a pool, at the card's head: disabled with its reason when the layout read says the Disk offers no space (an MBR
 * table, a Whole-disk Pool, or none left). While the layout isn't read it is offered: the page reads the Disk itself.
 */
function useAddPoolAction(disk: DiskDetail, layout: DiskLayout | undefined): { action: React.ReactNode; reason: React.ReactNode } {
  const reasonId = useId();
  const block = layout?.read === true ? layout.addPool : null;
  if (block === null) {
    return {
      action: (
        <RouterButtonLink variant="secondary" size="sm" to={addPoolPath(disk.id)}>
          Add a pool
        </RouterButtonLink>
      ),
      reason: null,
    };
  }
  return {
    action: (
      <Button variant="secondary" size="sm" disabled aria-describedby={reasonId}>
        Add a pool
      </Button>
    ),
    reason: (
      <p id={reasonId} className="m-0 type-body-sm text-fg-3">
        {addPoolDisabledTexts[block]}
      </p>
    ),
  };
}

/**
 * Partitions and pools: while the Disk is awake, its layout read from the host as a DiskLayoutBar, then a row per
 * partition with the Pool on it; otherwise the Pools as stored, with their Partition, and why the sizes aren't shown.
 * Add a pool sits at its head.
 */
export function PartitionsAndPoolsCard({ disk }: { readonly disk: DiskDetail }) {
  const awake = disk.state.power === "awake";
  const query = useDiskLayoutQuery(disk.id, awake);
  const layout = awake ? query.data : undefined;
  const rows = layout?.read === true ? readRows(disk, layout) : storedRows(disk);
  const caption = unreadCaption(disk, layout, awake && query.isError);
  const addPool = useAddPoolAction(disk, layout);
  const footer =
    caption === null && addPool.reason === null ? undefined : (
      <div className="flex flex-col gap-1">
        {addPool.reason}
        {caption}
      </div>
    );
  if (rows.length === 0) {
    return (
      <Card title="Partitions and pools" actions={addPool.action} {...(addPool.reason === null ? {} : { footer: addPool.reason })}>
        <p className="m-0 type-body text-fg-3">No pool on this disk.</p>
      </Card>
    );
  }
  return (
    <Card title="Partitions and pools" padding="none" actions={addPool.action} footer={footer}>
      {layout?.read === true && (
        <div className="border-b border-solid border-border-subtle p-card">
          <DiskLayoutBar label="Disk layout" sizeBytes={layout.sizeBytes} segments={layoutSegments(rows, layout.sizeBytes)} />
        </div>
      )}
      <DataTable columns={columns} rows={rows} rowKey="key" density="compact" caption="Partitions and pools on this disk" />
    </Card>
  );
}
