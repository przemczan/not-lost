import type { DiskSummary } from "@notlost/contracts";
import {
  Button,
  Card,
  DataTable,
  EmptyState,
  Icon,
  IconButton,
  Menu,
  PageHeader,
  type DataTableColumn,
  type MenuItem,
} from "@notlost/design-system";
import { Link, useNavigate } from "react-router";
import { poolPath, PoolStateBadge } from "../pools/index.ts";
import { DiskLastRunCell, DiskNextRunCell, DiskQueueCell } from "../sync/index.ts";
import { MISSING_VALUE, PageError, PageLoading } from "../ui/index.ts";
import { AddDiskDialog } from "./add-disk-dialog.tsx";
import { ADD_DISK_PATH, PREPARE_DISK_PATH } from "./disk-paths.ts";
import { partitionLabel } from "./disk-labels.ts";
import { onlyPoolOf, useDisksQuery } from "./disk-queries.ts";
import { DiskSpace } from "./disk-space.tsx";
import { DiskStateBadge } from "./disk-state-badge.tsx";

/** With one Pool, Browse files and View snapshots open its tabs; with several, Open `<pool>` for each. Settings is the Disk's. */
function DiskRowMenu({ disk }: { readonly disk: DiskSummary }) {
  const navigate = useNavigate();
  const go = (path: string) => () => void navigate(path);
  const only = onlyPoolOf(disk);
  const poolItems: MenuItem[] =
    only === null
      ? disk.pools.map((pool) => ({ label: `Open ${pool.name}`, onSelect: go(poolPath(pool.id)) }))
      : [
          { label: "Browse files", onSelect: go(poolPath(only.id, "files")) },
          { label: "View snapshots", onSelect: go(poolPath(only.id, "snapshots")) },
        ];
  return (
    <Menu
      trigger={<IconButton icon={<Icon name="more-horizontal" />} label={`Actions for ${disk.label}`} size="sm" />}
      items={[...poolItems, { label: "Settings", onSelect: go(`/disks/${encodeURIComponent(disk.id)}/settings`) }]}
    />
  );
}

type DiskPool = DiskSummary["pools"][number];

/** A Mirror's other side, seen from one of its Disks: "Mirror with Backup B"; null for a Single Pool. */
function mirrorLine(pool: DiskPool, member: DiskPool["members"][number] | undefined): string | null {
  if (pool.layout !== "mirror") return null;
  const other = pool.members.find((item) => item !== member);
  if (other === undefined || other.diskId === null) return "Mirror, other disk not added";
  return `Mirror with ${other.diskLabel ?? other.diskId}`;
}

/** One line per Pool on the Disk, in Partition order: its name, where it is on the Disk, its Mirror and its problem. */
function DiskPools({ disk }: { readonly disk: DiskSummary }) {
  if (disk.pools.length === 0) return MISSING_VALUE;
  const lines = disk.pools.map((pool) => {
    const member = pool.members.find((item) => item.diskId === disk.id);
    return {
      pool,
      place: member === undefined ? null : partitionLabel(member),
      mirror: mirrorLine(pool, member),
      number: member?.partitionNumber ?? 0,
    };
  });
  return (
    <span className="flex flex-col gap-1">
      {lines
        .toSorted((a, b) => a.number - b.number)
        .map(({ pool, place, mirror }) => (
          <span key={pool.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Link to={poolPath(pool.id)} className="type-mono text-fg-1 hover:underline">
              {pool.name}
            </Link>
            {place !== null && <span className="type-caption text-fg-3">{place}</span>}
            {mirror !== null && <span className="type-caption text-fg-3">{mirror}</span>}
            {pool.problem !== null && <PoolStateBadge pool={pool} />}
          </span>
        ))}
    </span>
  );
}

const columns: DataTableColumn<DiskSummary>[] = [
  {
    key: "disk",
    header: "Disk",
    render: (disk) => (
      <span className="flex flex-col">
        <Link to={`/disks/${encodeURIComponent(disk.id)}`} className="type-label text-fg-1 hover:underline">
          {disk.label}
        </Link>
        <span className="type-caption text-fg-3">{disk.model ?? MISSING_VALUE}</span>
      </span>
    ),
  },
  { key: "state", header: "State", render: (disk) => <DiskStateBadge state={disk.state} /> },
  { key: "pools", header: "Pools", render: (disk) => <DiskPools disk={disk} /> },
  { key: "space", header: "Space", render: (disk) => <DiskSpace disk={disk} /> },
  { key: "queue", header: "Queue", render: (disk) => <DiskQueueCell diskId={disk.id} /> },
  { key: "lastRun", header: "Last run", render: (disk) => <DiskLastRunCell diskId={disk.id} /> },
  { key: "nextRun", header: "Next run", render: (disk) => <DiskNextRunCell diskId={disk.id} /> },
  { key: "actions", header: <span className="sr-only">Actions</span>, align: "right", render: (disk) => <DiskRowMenu disk={disk} /> },
];

export interface DisksPageProps {
  /** Shows the Add disk dialog over the list (`/disks/new`). */
  addingDisk?: boolean;
}

/** `/disks`: every USB backup disk, live from the event stream. */
export function DisksPage({ addingDisk = false }: DisksPageProps) {
  const navigate = useNavigate();
  const disks = useDisksQuery();
  const data = disks.data;
  const openAdd = () => void navigate(ADD_DISK_PATH);
  const openPrepare = () => void navigate(PREPARE_DISK_PATH);

  return (
    <>
      <PageHeader
        title="Disks"
        description="The disks NotLost keeps safe."
        actions={
          <>
            <Button variant="secondary" onClick={openPrepare}>
              Prepare a disk
            </Button>
            <Button onClick={openAdd}>Add disk</Button>
          </>
        }
      />
      {disks.isPending && <PageLoading label="Loading disks…" />}
      {/* A failed refetch keeps the list it has: the event stream or the polling brings it up to date again. */}
      {disks.isError && data === undefined && (
        <PageError title="Couldn't load the disks" error={disks.error} onRetry={() => void disks.refetch()} />
      )}
      {data !== undefined &&
        (data.disks.length === 0 ? (
          <Card>
            <EmptyState
              icon="hard-drive"
              title="No disks yet"
              description="Add a disk that already has a ZFS pool, or prepare a new one."
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <Button variant="secondary" onClick={openPrepare}>
                    Prepare a disk
                  </Button>
                  <Button onClick={openAdd}>Add disk</Button>
                </div>
              }
            />
          </Card>
        ) : (
          <Card padding="none">
            <DataTable columns={columns} rows={data.disks} rowKey="id" caption="Disks" />
          </Card>
        ))}
      {addingDisk && <AddDiskDialog />}
    </>
  );
}
