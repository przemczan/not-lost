import type { DiskPreparation, HostPartition } from "@notlost/contracts";
import { Alert, Button, DataTable, type DataTableColumn } from "@notlost/design-system";
import { MISSING_VALUE } from "../../ui/index.ts";
import { formatSize } from "../format-bytes.ts";
import { type BackOut, StepCard, type StepPlace, Working } from "./step-card.tsx";

/** What the helper does in a wipe, in order. */
export const WIPE_STEPS = ["Clearing ZFS labels", "Removing signatures", "Clearing the partition table", "Checking it is empty"] as const;

const columns: DataTableColumn<HostPartition>[] = [
  { key: "number", header: "Partition", render: (partition) => `Partition ${partition.number}` },
  { key: "size", header: "Size", render: (partition) => formatSize(partition.sizeBytes) },
  {
    key: "fileSystem",
    header: "File system",
    render: (partition) =>
      partition.fileSystem === null
        ? MISSING_VALUE
        : partition.label === null
          ? partition.fileSystem
          : `${partition.fileSystem} (${partition.label})`,
  },
];

export interface WipeStepProps {
  readonly preparation: DiskPreparation;
  /** Opens the typed confirmation of `disk.wipe`. */
  readonly onWipe: () => void;
  readonly running: boolean;
  /** The host's message when the wipe failed. */
  readonly failure: string | null;
  readonly backOut: BackOut;
  /** The step's name and number in another flow; Prepare's own when left out. */
  readonly place?: StepPlace;
}

/** Wipe: the disk's layout as read, what a wipe does, and Wipe disk…, through the typed confirmation. */
export function WipeStep({ preparation, onWipe, running, failure, backOut, place }: WipeStepProps) {
  const { partitions, poolsFound } = preparation;
  return (
    <StepCard
      step={place ?? "wipe"}
      backOut={backOut}
      actions={
        <Button variant="danger" disabled={running} onClick={onWipe}>
          Wipe disk…
        </Button>
      }
    >
      {partitions.length === 0 && poolsFound.length === 0 ? (
        <p className="m-0 type-body text-fg-2">No partition or pool was found on this disk.</p>
      ) : (
        <>
          {partitions.length > 0 && (
            <DataTable columns={columns} rows={partitions} rowKey="number" density="compact" caption="On this disk" />
          )}
          {poolsFound.length > 0 && (
            <p className="m-0 type-body text-fg-2">
              Pools found: <span className="font-mono text-fg-1">{poolsFound.join(", ")}</span>
            </p>
          )}
        </>
      )}
      <Alert tone="info">
        Wiping removes the partition table and every signature, so the data on the disk can't be used. It isn't a secure erase.
      </Alert>
      {running && <Working label="Wiping the disk…" lines={WIPE_STEPS} />}
      {failure !== null && !running && (
        <Alert
          tone="danger"
          title="The wipe failed"
          action={
            <Button variant="secondary" size="sm" onClick={onWipe}>
              Try again
            </Button>
          }
        >
          <span className="block">The audit log has the entry.</span>
          <span className="block font-mono">{failure}</span>
        </Alert>
      )}
    </StepCard>
  );
}
