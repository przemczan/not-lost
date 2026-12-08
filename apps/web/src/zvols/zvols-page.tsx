import type { DatasetSummary } from "@notlost/contracts";
import {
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
import { lastPart, parentOf, compressionLabel, destroyedText, PropertiesDrawer, RenameDatasetDialog } from "../datasets/index.ts";
import { formatSize } from "../disks/index.ts";
import { isPoolImported, PoolNotImportedCard, READ_ONLY_REASON, readOnlyMenu, ReadOnlyTooltip, usePool } from "../pools/index.ts";
import { useDatasets } from "../snapshots/index.ts";
import { PageError, PageLoading } from "../ui/index.ts";
import { DestroyZvolDialog } from "./destroy-zvol-dialog.tsx";
import { NewZvolDialog } from "./new-zvol-dialog.tsx";
import { ResizeZvolDialog } from "./resize-zvol-dialog.tsx";

type Open =
  | { readonly kind: "properties"; readonly zvol: string }
  | { readonly kind: "new" }
  | { readonly kind: "resize"; readonly zvol: DatasetSummary }
  | { readonly kind: "rename"; readonly zvol: DatasetSummary }
  | { readonly kind: "destroy"; readonly zvol: DatasetSummary };

/** The Name cell: the path below the Pool, the parents' part muted and the last part in full weight; the full name is its Tooltip. */
function ZvolName({ zvol }: { readonly zvol: DatasetSummary }) {
  const parent = parentOf(zvol.path);
  return (
    <Tooltip content={zvol.name}>
      <span>
        {parent !== null && <span className="text-fg-3">{parent}/</span>}
        <strong className="font-semibold">{lastPart(zvol.path)}</strong>
      </span>
    </Tooltip>
  );
}

function columnsFor(menuOf: (zvol: DatasetSummary) => MenuItem[]): DataTableColumn<DatasetSummary>[] {
  return [
    { key: "name", header: "Name", render: (zvol) => <ZvolName zvol={zvol} /> },
    { key: "size", header: "Size", align: "right", render: (zvol) => formatSize(zvol.sizeBytes) },
    { key: "used", header: "Used", align: "right", render: (zvol) => formatSize(zvol.usedBytes) },
    {
      key: "thin",
      header: "Thin",
      render: (zvol) =>
        zvol.sparse === true ? (
          <Badge size="sm" tone="info">
            Thin
          </Badge>
        ) : null,
    },
    { key: "compression", header: "Compression", render: (zvol) => compressionLabel(zvol.compression) },
    { key: "readOnly", header: "Read-only", render: (zvol) => (zvol.readOnly ? "Yes" : <span className="text-fg-3">No</span>) },
    {
      key: "actions",
      header: "",
      align: "right",
      render: (zvol) => (
        <Menu
          trigger={<IconButton icon={<Icon name="more-horizontal" />} label={`Actions for ${zvol.name}`} size="sm" />}
          items={menuOf(zvol)}
        />
      ),
    },
  ];
}

/** `/pools/:poolId/zvols`: the Pool's Zvols, and New zvol, Properties, Resize, Rename and Destroy. */
export function ZvolsPage() {
  const { pool, actions } = usePool();
  const imported = isPoolImported(pool.state);
  const query = useDatasets(pool.id, imported);
  const toast = useToast();
  const [open, setOpen] = useState<Open | null>(null);
  const browsing = pool.leases.some((lease) => lease.kind === "browse");
  // Open read-only (devices 0012), every change is disabled with why.
  const readOnly = actions.readOnly;

  if (!imported) return <PoolNotImportedCard pool={pool} actions={actions} what="zvols" />;
  if (query.isPending) return <PageLoading label="Loading zvols…" />;
  if (query.isError) return <PageError title="Couldn't load the zvols" error={query.error} onRetry={() => void query.refetch()} />;

  const all = query.data.datasets;
  const zvols = all.filter((dataset) => dataset.type === "zvol");
  const close = () => setOpen(null);

  const menuOf = (zvol: DatasetSummary): MenuItem[] => {
    const properties: MenuItem = { label: "Properties", onSelect: () => setOpen({ kind: "properties", zvol: zvol.name }) };
    return readOnlyMenu(
      [
        properties,
        { label: "Resize", onSelect: () => setOpen({ kind: "resize", zvol }) },
        { label: "Rename", onSelect: () => setOpen({ kind: "rename", zvol }) },
        { divider: true },
        { label: "Destroy", danger: true, onSelect: () => setOpen({ kind: "destroy", zvol }) },
      ],
      readOnly,
      [properties],
    );
  };

  const newButton = (
    <ReadOnlyTooltip readOnly={readOnly}>
      <Button variant="secondary" iconLeft={<Icon name="plus" size={14} />} disabled={readOnly} onClick={() => setOpen({ kind: "new" })}>
        New zvol
      </Button>
    </ReadOnlyTooltip>
  );

  return (
    <>
      <Card title="Zvols" subtitle="Block devices in this pool, for VMs and iSCSI." actions={newButton} padding="none">
        {zvols.length === 0 ? (
          <EmptyState
            icon="hard-drive"
            title={
              <>
                No zvols in <span className="font-mono">{pool.name}</span>
              </>
            }
            description="A zvol is a block device of a fixed size, such as a VM's disk."
            action={newButton}
          />
        ) : (
          <DataTable caption="Zvols" columns={columnsFor(menuOf)} rows={zvols} rowKey="name" highlightRowOnHover />
        )}
      </Card>
      {open?.kind === "properties" && (
        <PropertiesDrawer
          poolId={pool.id}
          dataset={open.zvol}
          browsing={browsing}
          saveBlocked={readOnly ? READ_ONLY_REASON : null}
          onSaved={() => {
            close();
            toast.show({ tone: "success", title: `Properties of ${open.zvol} saved` });
          }}
          onClose={close}
        />
      )}
      {open?.kind === "new" && (
        <NewZvolDialog
          poolId={pool.id}
          datasets={all}
          inside={all.find((dataset) => dataset.path === "")?.name ?? pool.name}
          onCreated={(name) => {
            close();
            toast.show({ tone: "success", title: `${name} created` });
          }}
          onClose={close}
        />
      )}
      {open?.kind === "resize" && (
        <ResizeZvolDialog
          poolId={pool.id}
          zvol={open.zvol}
          browsing={browsing}
          onResized={(sizeBytes) => {
            close();
            toast.show({ tone: "success", title: `${open.zvol.name} resized to ${formatSize(sizeBytes)}` });
          }}
          onClose={close}
        />
      )}
      {open?.kind === "rename" && (
        <RenameDatasetDialog
          kind="zvol"
          poolId={pool.id}
          datasets={all}
          dataset={open.zvol}
          browsing={browsing}
          onRenamed={(name) => {
            close();
            toast.show({ tone: "success", title: `${open.zvol.name} renamed to ${name}` });
          }}
          onClose={close}
        />
      )}
      {open?.kind === "destroy" && (
        <DestroyZvolDialog
          poolId={pool.id}
          zvol={open.zvol}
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
