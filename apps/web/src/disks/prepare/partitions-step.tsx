import { MAX_NEW_PARTITIONS, type DiskPreparation, type WritePartitionsBody } from "@notlost/contracts";
import { Alert, Button, DataTable, Icon, IconButton, QuotaMeter, RadioGroup, type DataTableColumn } from "@notlost/design-system";
import { useId, useState } from "react";
import { ApiError } from "../requests.ts";
import { bytesTyped, SizeInput, type SizeAmount } from "../../ui/index.ts";
import { errorMessage } from "../use-disk-action.ts";
import { stepActivity } from "./prepare-activity.ts";
import { useWritePartitions } from "./prepare-queries.ts";
import { type BackOut, StepCard, Working } from "./step-card.tsx";

const MIB = 1024 * 1024;

/** A size as typed, rounded down to whole MiB, as the partition table takes it; null when it isn't a number above 0. */
export function partitionBytes(size: SizeAmount): number | null {
  const bytes = bytesTyped(size);
  if (bytes === null) return null;
  const rounded = Math.floor(bytes / MIB) * MIB;
  return rounded > 0 ? rounded : null;
}

type Row = { readonly kind: "fixed"; readonly index: number } | { readonly kind: "rest" };

const emptySize: SizeAmount = { amount: "", unit: "TB" };

export interface PartitionsStepProps {
  readonly preparation: DiskPreparation;
  readonly backOut: BackOut;
}

/**
 * Partitions: Whole disk, where `zpool create` makes its own table, or a table of sizes whose last row is the rest of
 * the disk, with the fixed sizes as a meter against the disk's size.
 */
export function PartitionsStep({ preparation, backOut }: PartitionsStepProps) {
  const baseId = useId();
  const write = useWritePartitions(preparation.busId);
  const activity = stepActivity(preparation, "partitions", write);
  const [layout, setLayout] = useState<"whole" | "several">("whole");
  const [sizes, setSizes] = useState<readonly SizeAmount[]>([emptySize]);
  const [tried, setTried] = useState(false);
  const diskBytes = preparation.disk?.sizeBytes ?? null;

  const bytes = sizes.map(partitionBytes);
  const fixedBytes = bytes.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  const rowError = (index: number): string | undefined => {
    const size = sizes[index];
    if (size === undefined || bytes[index] !== null) return undefined;
    return size.amount.trim() === "" && !tried ? undefined : "Enter a size above 0.";
  };
  const over = diskBytes !== null && fixedBytes >= diskBytes;
  const invalid = bytes.some((value) => value === null) || over;

  const submit = () => {
    if (layout === "whole") {
      write.mutate({ layout: "whole" });
      return;
    }
    setTried(true);
    if (invalid) return;
    const body: WritePartitionsBody = {
      partitions: [...bytes.map((value) => ({ sizeBytes: value ?? 0 })), { sizeBytes: "rest" as const }],
    };
    write.mutate(body);
  };

  const rows: Row[] = [...sizes.map((_, index) => ({ kind: "fixed" as const, index })), { kind: "rest" }];
  const labelId = (row: Row) => `${baseId}-p${row.kind === "rest" ? "rest" : row.index}`;
  const numberOf = (row: Row) => (row.kind === "rest" ? sizes.length + 1 : row.index + 1);
  const columns: DataTableColumn<Row>[] = [
    {
      key: "number",
      header: "Partition",
      render: (row) => <span id={labelId(row)}>{`Partition ${numberOf(row)}`}</span>,
    },
    {
      key: "size",
      header: "Size",
      wrap: true,
      render: (row) => {
        if (row.kind === "rest") return <span className="type-body text-fg-2">Rest of the disk</span>;
        const error = rowError(row.index);
        const errorId = `${labelId(row)}-error`;
        return (
          <div className="flex flex-col gap-1">
            <SizeInput
              label={`Partition ${numberOf(row)} size`}
              aria-labelledby={labelId(row)}
              {...(error === undefined ? {} : { "aria-describedby": errorId, "aria-invalid": true })}
              value={sizes[row.index] ?? emptySize}
              disabled={activity.running}
              onChange={(next) => setSizes((current) => current.map((size, index) => (index === row.index ? next : size)))}
            />
            {error !== undefined && (
              <span id={errorId} className="type-body-sm text-danger-fg">
                {error}
              </span>
            )}
          </div>
        );
      },
    },
    {
      key: "remove",
      header: <span className="sr-only">Remove</span>,
      align: "right",
      render: (row) =>
        row.kind === "rest" ? null : (
          <IconButton
            icon={<Icon name="x" />}
            label={`Remove partition ${numberOf(row)}`}
            size="sm"
            disabled={activity.running}
            onClick={() => setSizes((current) => current.filter((_, index) => index !== row.index))}
          />
        ),
    },
  ];

  // A refusal the host didn't run commands for, such as `invalid-partitions`: the request's own error.
  const refused = write.isError && !(write.error instanceof ApiError && write.error.status === 502) && !activity.running;

  return (
    <StepCard
      step="partitions"
      backOut={backOut}
      actions={
        <Button loading={activity.running} onClick={submit}>
          {layout === "whole" ? "Continue" : "Write partitions"}
        </Button>
      }
    >
      <RadioGroup
        label="Layout"
        name="partition-layout"
        value={layout}
        disabled={activity.running}
        onChange={(value) => setLayout(value === "several" ? "several" : "whole")}
        options={[
          {
            value: "whole",
            label: "Whole disk",
            description: "One pool on the whole disk. NotLost writes no partition table: zpool makes its own.",
          },
          { value: "several", label: "Several partitions", description: "A pool on each partition, up to 16." },
        ]}
      />
      {layout === "several" && (
        <>
          <DataTable columns={columns} rows={rows} rowKey={labelId} density="compact" caption="Partitions" />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Button
              variant="secondary"
              size="sm"
              iconLeft={<Icon name="plus" />}
              disabled={rows.length >= MAX_NEW_PARTITIONS || activity.running}
              onClick={() => setSizes((current) => [...current, emptySize])}
            >
              Add partition
            </Button>
            <span className="type-body-sm text-fg-3">Sizes are rounded down to whole MiB.</span>
          </div>
          {diskBytes !== null && <QuotaMeter label="Fixed sizes" usedBytes={fixedBytes} limitBytes={diskBytes} />}
          {over && <Alert tone="danger">The sizes add up to the disk's size or more, so nothing is left for the rest of the disk.</Alert>}
        </>
      )}
      {activity.running && layout === "several" && <Working label="Writing the partition table…" lines={[]} />}
      {activity.failure !== null && (
        <Alert
          tone="danger"
          title="Couldn't write the partitions"
          action={
            <Button variant="secondary" size="sm" onClick={submit}>
              Try again
            </Button>
          }
        >
          <span className="font-mono">{activity.failure}</span>
        </Alert>
      )}
      {refused && (
        <Alert tone="danger" title="Couldn't write the partitions">
          {errorMessage(write.error)}
        </Alert>
      )}
    </StepCard>
  );
}
