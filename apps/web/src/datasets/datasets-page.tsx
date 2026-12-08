import type { ConfirmationPreview, DatasetSummary, PoolDetail } from "@notlost/contracts";
import {
  Alert,
  Badge,
  Button,
  Card,
  DataTable,
  EmptyState,
  Icon,
  IconButton,
  Menu,
  Tooltip,
  useToast,
  type DataTableColumn,
  type MenuItem,
} from "@notlost/design-system";
import { useState } from "react";
import { errorMessage, formatSize } from "../disks/index.ts";
import { usePool, type PoolActions } from "../pools/index.ts";
import { useDatasets } from "../snapshots/index.ts";
import { PageError, PageLoading } from "../ui/index.ts";
import { depthOf, lastPart, parentOf } from "./dataset-labels.ts";
import { DestroyDatasetDialog } from "./destroy-dataset-dialog.tsx";
import { compressionLabel } from "./dataset-property-labels.ts";
import { NewDatasetDialog } from "./new-dataset-dialog.tsx";
import { PropertiesDrawer } from "./properties-drawer.tsx";
import { RenameDatasetDialog } from "./rename-dataset-dialog.tsx";

type Open =
  | { readonly kind: "properties"; readonly dataset: string }
  | { readonly kind: "new"; readonly inside: string }
  | { readonly kind: "rename"; readonly dataset: DatasetSummary }
  | { readonly kind: "destroy"; readonly dataset: DatasetSummary };

/** "`tank/pve` and 3 more destroyed, 412 GB freed": the Datasets and Zvols that went, not their snapshots. */
export function destroyedText(preview: ConfirmationPreview): string {
  const more = preview.goes.datasets.length + preview.goes.zvols.length - 1;
  return `${preview.dataset}${more > 0 ? ` and ${more} more` : ""} destroyed, ${formatSize(preview.reclaimBytes)} freed`;
}

/**
 * The Name cell of the tree: the path below the Pool, indented one step per level, the parents' part muted and the
 * last part in full weight; the full name is its Tooltip. The root dataset shows the Pool's name and a badge.
 */
function DatasetName({ dataset }: { readonly dataset: DatasetSummary }) {
  if (dataset.path === "") {
    return (
      <span className="flex items-center gap-2">
        <strong className="font-semibold">{dataset.name}</strong>
        <Badge size="sm">Root dataset</Badge>
      </span>
    );
  }
  const parent = parentOf(dataset.path);
  return (
    <span className="flex items-center">
      {Array.from({ length: depthOf(dataset.name) }, (_, level) => (
        <span key={level} data-indent aria-hidden="true" className="w-5 flex-none" />
      ))}
      <Tooltip content={dataset.name}>
        <span>
          {parent !== null && <span className="text-fg-3">{parent}/</span>}
          <strong className="font-semibold">{lastPart(dataset.path)}</strong>
        </span>
      </Tooltip>
    </span>
  );
}

function columnsFor(menuOf: (dataset: DatasetSummary) => MenuItem[]): DataTableColumn<DatasetSummary>[] {
  return [
    { key: "name", header: "Name", render: (dataset) => <DatasetName dataset={dataset} /> },
    { key: "used", header: "Used", align: "right", render: (dataset) => formatSize(dataset.usedBytes) },
    { key: "available", header: "Available", align: "right", render: (dataset) => formatSize(dataset.availableBytes) },
    {
      key: "quota",
      header: "Quota",
      align: "right",
      render: (dataset) => (dataset.quotaBytes === null ? <span className="text-fg-3">—</span> : formatSize(dataset.quotaBytes)),
    },
    {
      key: "mountpoint",
      header: "Mountpoint",
      render: (dataset) =>
        dataset.mountpoint === null ? (
          <span className="text-fg-3">Not mounted</span>
        ) : (
          <span className="font-mono">{dataset.mountpoint}</span>
        ),
    },
    { key: "compression", header: "Compression", render: (dataset) => compressionLabel(dataset.compression) },
    {
      key: "actions",
      header: "",
      align: "right",
      render: (dataset) => (
        <Menu
          trigger={<IconButton icon={<Icon name="more-horizontal" />} label={`Actions for ${dataset.name}`} size="sm" />}
          items={menuOf(dataset)}
        />
      ),
    },
  ];
}

/** Not imported: listing the datasets needs the Pool, and opening the page never wakes it. */
function WakeToList({ pool, actions }: { readonly pool: PoolDetail; readonly actions: PoolActions }) {
  return (
    <Card>
      <EmptyState
        icon="hard-drive"
        title="Wake the pool to list its datasets"
        description={`${pool.name} isn't imported, so its datasets can't be read.`}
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

/** `/pools/:poolId/datasets`: the Pool's Datasets as a tree, and Properties, New dataset, Rename and Destroy. */
export function DatasetsPage() {
  const { pool, actions } = usePool();
  const imported = pool.state === "imported";
  const query = useDatasets(pool.id, imported);
  const toast = useToast();
  const [open, setOpen] = useState<Open | null>(null);
  const browsing = pool.leases.some((lease) => lease.kind === "browse");

  if (!imported) return <WakeToList pool={pool} actions={actions} />;
  if (query.isPending) return <PageLoading label="Loading datasets…" />;
  if (query.isError) return <PageError title="Couldn't load the datasets" error={query.error} onRetry={() => void query.refetch()} />;

  const all = query.data.datasets;
  const filesystems = all.filter((dataset) => dataset.type === "filesystem");
  const root = filesystems.find((dataset) => dataset.path === "")?.name ?? pool.name;
  const close = () => setOpen(null);

  const menuOf = (dataset: DatasetSummary): MenuItem[] => {
    const properties: MenuItem = { label: "Properties", onSelect: () => setOpen({ kind: "properties", dataset: dataset.name }) };
    const inside: MenuItem = { label: "New dataset inside", onSelect: () => setOpen({ kind: "new", inside: dataset.name }) };
    // The root dataset goes only with the Pool, on Pool › Settings.
    if (dataset.path === "") return [properties, inside];
    return [
      properties,
      inside,
      { label: "Rename", onSelect: () => setOpen({ kind: "rename", dataset }) },
      { divider: true },
      { label: "Destroy", danger: true, onSelect: () => setOpen({ kind: "destroy", dataset }) },
    ];
  };

  const newButton = (
    <Button variant="secondary" iconLeft={<Icon name="plus" size={14} />} onClick={() => setOpen({ kind: "new", inside: root })}>
      New dataset
    </Button>
  );

  return (
    <>
      <Card title="Datasets" subtitle="In zfs list order, parents before children." actions={newButton} padding="none">
        {filesystems.length <= 1 ? (
          <EmptyState
            icon="folder-plus"
            title={
              <>
                No datasets in <span className="font-mono">{pool.name}</span> yet
              </>
            }
            description="A dataset is a folder of its own, with its own snapshots and properties."
            action={newButton}
          />
        ) : (
          <DataTable caption="Datasets" columns={columnsFor(menuOf)} rows={filesystems} rowKey="name" highlightRowOnHover />
        )}
      </Card>
      {open?.kind === "properties" && (
        <PropertiesDrawer
          poolId={pool.id}
          dataset={open.dataset}
          browsing={browsing}
          onSaved={() => {
            close();
            toast.show({ tone: "success", title: `Properties of ${open.dataset} saved` });
          }}
          onClose={close}
        />
      )}
      {open?.kind === "new" && (
        <NewDatasetDialog
          poolId={pool.id}
          datasets={all}
          inside={open.inside}
          onCreated={(name) => {
            close();
            toast.show({ tone: "success", title: `${name} created` });
          }}
          onClose={close}
        />
      )}
      {open?.kind === "rename" && (
        <RenameDatasetDialog
          poolId={pool.id}
          datasets={all}
          dataset={open.dataset}
          browsing={browsing}
          onRenamed={(name) => {
            close();
            toast.show({ tone: "success", title: `${open.dataset.name} renamed to ${name}` });
          }}
          onClose={close}
        />
      )}
      {open?.kind === "destroy" && (
        <DestroyDatasetDialog
          poolId={pool.id}
          dataset={open.dataset}
          browsing={browsing}
          onDestroyed={(preview) => {
            close();
            toast.show({ tone: "success", title: destroyedText(preview) });
          }}
          onClose={close}
        />
      )}
    </>
  );
}
