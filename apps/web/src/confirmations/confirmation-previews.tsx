import type {
  ConfirmationOperation,
  ConfirmationPreview,
  DatasetDestroyPreview,
  DiskWipePreview,
  MirrorDiskReplacePreview,
  PartitionClearPreview,
  PoolDestroyPreview,
  ZvolDestroyPreview,
  ZvolResizePreview,
} from "@notlost/contracts";
import type * as React from "react";
import { formatSize } from "../disks/index.ts";

/** Each kind lists its first few names, then the rest as a count. */
export const PREVIEW_LIST_MAX = 5;

/** The preview of one operation. */
type PreviewOf<Operation extends ConfirmationOperation> = Extract<ConfirmationPreview, { operation: Operation }>;

/** One kind of what goes: its heading with the count, its first names, and "and 9 more snapshots". */
function GoesGroup({ title, names, noun }: { readonly title: string; readonly names: readonly string[]; readonly noun: string }) {
  if (names.length === 0) return null;
  const rest = names.length - PREVIEW_LIST_MAX;
  return (
    <section aria-label={title} className="flex flex-col gap-1">
      <h4 className="m-0 flex justify-between type-caption text-fg-3">
        <span>{title}</span>
        <span>{names.length}</span>
      </h4>
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {names.slice(0, PREVIEW_LIST_MAX).map((name) => (
          <li key={name} className="type-body-sm font-mono break-all text-fg-1">
            {name}
          </li>
        ))}
        {rest > 0 && (
          <li className="type-body-sm text-fg-3">
            and {rest} more {noun}
          </li>
        )}
      </ul>
    </section>
  );
}

/** A Dataset or a Zvol destroy: every Dataset, Zvol and snapshot that goes, by kind, then the space freed. */
function DatasetDestroyBody({ preview }: { readonly preview: DatasetDestroyPreview }) {
  const { goes } = preview;
  return (
    <>
      <GoesGroup title="Datasets" names={goes.datasets} noun="datasets" />
      <GoesGroup title="Zvols" names={goes.zvols} noun="zvols" />
      <GoesGroup title="Snapshots" names={goes.snapshots} noun="snapshots" />
      <TotalLine label="Space freed" bytes={preview.reclaimBytes} />
    </>
  );
}

/** One line of a total: its label and its size, above a rule. */
function TotalLine({ label, bytes }: { readonly label: string; readonly bytes: number }) {
  return (
    <p className="m-0 flex justify-between border-t border-solid border-border-subtle pt-2 type-body-sm">
      <span className="text-fg-2">{label}</span>
      <strong className="text-fg-1">{formatSize(bytes)}</strong>
    </p>
  );
}

/** A Zvol destroy: the Zvol, its snapshots, then the space freed. */
function ZvolDestroyBody({ preview }: { readonly preview: ZvolDestroyPreview }) {
  return (
    <>
      <GoesGroup title="Zvols" names={[preview.zvol]} noun="zvols" />
      <GoesGroup title="Snapshots" names={preview.snapshots} noun="snapshots" />
      <TotalLine label="Space freed" bytes={preview.reclaimBytes} />
    </>
  );
}

/** A Zvol shrink: its size now and after, then the bytes past the new end, whose data is lost. */
function ZvolResizeBody({ preview }: { readonly preview: ZvolResizePreview }) {
  return (
    <>
      <p className="m-0 type-body-sm font-mono break-all text-fg-1">{preview.zvol}</p>
      <dl className="m-0 flex flex-col gap-1 type-body-sm">
        <div className="flex justify-between">
          <dt className="text-fg-2">Size now</dt>
          <dd className="m-0 text-fg-1">{formatSize(preview.sizeBytesNow)}</dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-fg-2">Size after</dt>
          <dd className="m-0 text-fg-1">{formatSize(preview.sizeBytesAfter)}</dd>
        </div>
      </dl>
      <TotalLine label="Lost past the new end" bytes={preview.bytesLost} />
    </>
  );
}

/** Rows of what a target is: a label and its value. */
interface Fact {
  readonly label: string;
  readonly value: string;
  /** A name or an id, in mono. */
  readonly mono?: boolean;
}

function Facts({ rows }: { readonly rows: readonly Fact[] }) {
  return (
    <dl className="m-0 flex flex-col gap-1 type-body-sm">
      {rows.map(({ label, value, mono }) => (
        <div key={label} className="flex justify-between gap-3">
          <dt className="text-fg-2">{label}</dt>
          <dd className={`m-0 min-w-0 text-right break-all text-fg-1${mono === true ? " font-mono" : ""}`}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** A wipe: the disk (model, size, USB port, fingerprint), each Partition with its size and file system, and the pools found. */
function DiskWipeBody({ preview }: { readonly preview: DiskWipePreview }) {
  const { goes } = preview;
  const partitions = goes.partitions.map(
    (partition) => `Partition ${partition.number} · ${formatSize(partition.sizeBytes)} · ${partition.fileSystem ?? "no file system"}`,
  );
  return (
    <>
      <Facts
        rows={[
          { label: "Disk", value: preview.model ?? preview.product },
          { label: "Size", value: formatSize(preview.sizeBytes) },
          { label: "USB port", value: preview.busId, mono: true },
          { label: "Fingerprint", value: preview.fingerprint, mono: true },
        ]}
      />
      {partitions.length === 0 && goes.pools.length === 0 ? (
        <p className="m-0 type-body-sm text-fg-3">No partition or pool was found on it.</p>
      ) : (
        <>
          <GoesGroup title="Partitions" names={partitions} noun="partitions" />
          <GoesGroup title="Pools" names={goes.pools} noun="pools" />
        </>
      )}
    </>
  );
}

/** A pool destroy: its name, GUID, size and allocated, its disks, then what is in it. */
function PoolDestroyBody({ preview }: { readonly preview: PoolDestroyPreview }) {
  const inside = [plural(preview.datasets, "dataset"), plural(preview.zvols, "zvol"), plural(preview.snapshots, "snapshot")].join(", ");
  return (
    <>
      <Facts
        rows={[
          { label: "Pool", value: preview.pool, mono: true },
          { label: "GUID", value: preview.guid, mono: true },
          { label: "Size", value: formatSize(preview.sizeBytes) },
          { label: "Allocated", value: formatSize(preview.allocatedBytes) },
          { label: "Disks", value: preview.disks.join(", ") },
        ]}
      />
      <p className="m-0 border-t border-solid border-border-subtle pt-2 type-body-sm text-fg-1">{inside}</p>
    </>
  );
}

/**
 * A mirror disk replace: the Pool, the side that leaves by its Disk (the Pool's own label when the caller knows it,
 * else the helper's name for it) and vdev GUID, then the new disk.
 */
export function MirrorDiskReplaceBody({
  preview,
  leavingLabel,
}: {
  readonly preview: MirrorDiskReplacePreview;
  readonly leavingLabel?: string | null | undefined;
}) {
  const { leaving, newDisk } = preview;
  const helperName = leaving.disk ?? "Missing";
  const leaves = leavingLabel === undefined || leavingLabel === null ? helperName : `${leavingLabel} (${helperName})`;
  return (
    <>
      <Facts
        rows={[
          { label: "Pool", value: preview.pool, mono: true },
          { label: "GUID", value: preview.guid, mono: true },
        ]}
      />
      <section aria-label="Leaves the pool" className="flex flex-col gap-1 border-t border-solid border-border-subtle pt-2">
        <h4 className="m-0 type-caption text-fg-3">Leaves the pool</h4>
        <Facts
          rows={[
            { label: "Disk", value: leaves },
            { label: "Vdev GUID", value: leaving.vdevGuid, mono: true },
          ]}
        />
      </section>
      <section aria-label="New disk" className="flex flex-col gap-1 border-t border-solid border-border-subtle pt-2">
        <h4 className="m-0 type-caption text-fg-3">New disk</h4>
        <Facts
          rows={[
            { label: "Disk", value: newDisk.model ?? newDisk.busId },
            ...(newDisk.sizeBytes === null ? [] : [{ label: "Size", value: formatSize(newDisk.sizeBytes) }]),
            { label: "USB port", value: newDisk.busId, mono: true },
            { label: "Fingerprint", value: newDisk.fingerprint, mono: true },
          ]}
        />
      </section>
    </>
  );
}

/** A destroyed pool's label cleared: the Disk, the Partition with its number and size, and the old pool's name and GUID. */
function PartitionClearBody({ preview }: { readonly preview: PartitionClearPreview }) {
  return (
    <>
      <Facts
        rows={[
          { label: "Disk", value: preview.disk },
          { label: "USB port", value: preview.busId, mono: true },
          { label: "Fingerprint", value: preview.fingerprint, mono: true },
        ]}
      />
      <section aria-label="Partition" className="flex flex-col gap-1 border-t border-solid border-border-subtle pt-2">
        <h4 className="m-0 type-caption text-fg-3">Partition</h4>
        <Facts
          rows={[
            { label: "Number", value: String(preview.partition.number) },
            { label: "Size", value: formatSize(preview.partition.sizeBytes) },
            { label: "Unique id", value: preview.partition.uuid, mono: true },
          ]}
        />
      </section>
      <section aria-label="Destroyed pool" className="flex flex-col gap-1 border-t border-solid border-border-subtle pt-2">
        <h4 className="m-0 type-caption text-fg-3">Destroyed pool</h4>
        <Facts
          rows={[
            { label: "Pool", value: preview.oldPool.name, mono: true },
            { label: "GUID", value: preview.oldPool.guid, mono: true },
          ]}
        />
      </section>
    </>
  );
}

/** What goes for each operation, as its preview says it; a later operation adds its entry here. */
export const confirmationPreviews: { readonly [Operation in ConfirmationOperation]: (preview: PreviewOf<Operation>) => React.ReactNode } = {
  "dataset.destroy": (preview) => <DatasetDestroyBody preview={preview} />,
  "zvol.destroy": (preview) => <ZvolDestroyBody preview={preview} />,
  "zvol.resize": (preview) => <ZvolResizeBody preview={preview} />,
  "disk.wipe": (preview) => <DiskWipeBody preview={preview} />,
  "pool.destroy": (preview) => <PoolDestroyBody preview={preview} />,
  "pool.replaceMirrorDisk": (preview) => <MirrorDiskReplaceBody preview={preview} />,
  "partition.clearDestroyedPool": (preview) => <PartitionClearBody preview={preview} />,
};

/**
 * The heading of the preview's box: "What goes", or "What changes" for a replace, where only one side leaves and a
 * new disk comes in.
 */
export function previewHeading(operation: ConfirmationOperation): string {
  return operation === "pool.replaceMirrorDisk" ? "What changes" : "What goes";
}

/** Renders the preview by its operation. */
export function renderConfirmationPreview(preview: ConfirmationPreview): React.ReactNode {
  if (preview.operation === "dataset.destroy") return confirmationPreviews["dataset.destroy"](preview);
  if (preview.operation === "zvol.destroy") return confirmationPreviews["zvol.destroy"](preview);
  if (preview.operation === "zvol.resize") return confirmationPreviews["zvol.resize"](preview);
  if (preview.operation === "disk.wipe") return confirmationPreviews["disk.wipe"](preview);
  if (preview.operation === "pool.replaceMirrorDisk") return confirmationPreviews["pool.replaceMirrorDisk"](preview);
  if (preview.operation === "partition.clearDestroyedPool") return confirmationPreviews["partition.clearDestroyedPool"](preview);
  return confirmationPreviews["pool.destroy"](preview);
}
