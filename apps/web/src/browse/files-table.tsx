import { downloadFileUrl, type BrowseEntry } from "@notlost/contracts";
import { Badge, Button, ButtonLink, DataTable, Icon, Tooltip, type DataTableColumn } from "@notlost/design-system";
import { Link } from "react-router";
import { formatSize } from "../disks/index.ts";
import { formatTime, MISSING_VALUE } from "../ui/index.ts";
import { childPath, entryTypeIcons, entryTypeLabels, isFolder, notDownloadableMessages, opens } from "./browse-labels.ts";
import { browseSearch, type BrowseLocation } from "./browse-queries.ts";

interface FilesTableProps {
  readonly diskId: string;
  readonly location: BrowseLocation;
  readonly entries: BrowseEntry[];
  /** Browse dataset on a dataset folder; undefined offers none (a dataset scope). */
  readonly onBrowseDataset?: ((entry: BrowseEntry) => void) | undefined;
}

function NameCell({ entry, location }: { readonly entry: BrowseEntry; readonly location: BrowseLocation }) {
  const to = { search: browseSearch({ ...location, path: childPath(location.path, entry.name), page: 1 }) };
  return (
    <span className="inline-flex items-center gap-2">
      <span aria-hidden="true" className="grid text-fg-3">
        <Icon name={entryTypeIcons[entry.type]} size={16} />
      </span>
      {opens(entry) ? (
        <Link to={to} className="type-label text-fg-1 hover:underline">
          {entry.displayName}
        </Link>
      ) : (
        <span>{entry.displayName}</span>
      )}
      {entry.type === "dataset" && <Badge tone="neutral">Dataset</Badge>}
      {entry.linkTarget !== undefined && <span className="text-fg-3">→ {entry.linkTarget}</span>}
      {entry.type === "special" && <Badge tone="neutral">Special file</Badge>}
      {entry.error !== undefined && <Badge tone="danger">Unreadable: {entry.error.code}</Badge>}
    </span>
  );
}

function ActionCell({
  diskId,
  entry,
  location,
  onBrowseDataset,
}: {
  readonly diskId: string;
  readonly entry: BrowseEntry;
  readonly location: BrowseLocation;
  readonly onBrowseDataset: FilesTableProps["onBrowseDataset"];
}) {
  if (entry.type === "dataset" && onBrowseDataset !== undefined && opens(entry))
    return (
      <Button
        variant="secondary"
        size="sm"
        aria-label={`Browse dataset ${entry.displayName}`}
        iconRight={<Icon name="arrow-right" size={14} />}
        onClick={() => onBrowseDataset(entry)}
      >
        Browse dataset
      </Button>
    );
  // Folders aren't files: they open instead, and offer no Download at all.
  if (isFolder(entry)) return null;
  const label = `Download ${entry.displayName}`;
  if (entry.downloadable)
    return (
      <ButtonLink
        variant="secondary"
        size="sm"
        href={downloadFileUrl(diskId, {
          dataset: location.dataset,
          snapshot: location.snapshot,
          path: childPath(location.path, entry.name),
        })}
        download
        aria-label={label}
        iconLeft={<Icon name="download" size={14} />}
      >
        Download
      </ButtonLink>
    );
  return (
    <Tooltip content={notDownloadableMessages[entry.reason ?? "not-a-file"]} side="left">
      <Button variant="secondary" size="sm" disabled aria-label={label} iconLeft={<Icon name="download" size={14} />}>
        Download
      </Button>
    </Tooltip>
  );
}

/**
 * Unique in a folder: `name` is lossy for a name that isn't UTF-8, and its escaped `displayName` can equal a real
 * UTF-8 name spelled with a backslash (`a\x80`), so the two kinds are kept apart.
 */
const entryKey = (entry: BrowseEntry) => `${entry.reason === "not-utf8" ? "escaped" : "utf8"}:${entry.displayName}`;

/** The entries of one page of a folder: Name, Type, Size, Modified, and Download or Browse dataset. */
export function FilesTable({ diskId, location, entries, onBrowseDataset }: FilesTableProps) {
  const columns: DataTableColumn<BrowseEntry>[] = [
    { key: "name", header: "Name", render: (entry) => <NameCell entry={entry} location={location} /> },
    { key: "type", header: "Type", muted: true, render: (entry) => entryTypeLabels[entry.type] },
    {
      key: "size",
      header: "Size",
      align: "right",
      render: (entry) => (entry.type === "file" ? formatSize(entry.sizeBytes) : MISSING_VALUE),
    },
    { key: "modified", header: "Modified", muted: true, render: (entry) => formatTime(entry.modifiedAt) },
    {
      key: "download",
      header: <span className="sr-only">Download</span>,
      align: "right",
      render: (entry) => <ActionCell diskId={diskId} entry={entry} location={location} onBrowseDataset={onBrowseDataset} />,
    },
  ];
  return <DataTable columns={columns} rows={entries} rowKey={entryKey} caption="Files" highlightRowOnHover />;
}
