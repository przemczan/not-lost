import type { DiskPreparation, PreparationPool } from "@notlost/contracts";
import { Alert, Badge, Button, DataTable, Disclosure, Icon, Input, type DataTableColumn } from "@notlost/design-system";
import { useState } from "react";
import { ApiError } from "../requests.ts";
import type { BadgeTone } from "../disk-labels.ts";
import { formatSize } from "../format-bytes.ts";
import { errorMessage } from "../use-disk-action.ts";
import { stepActivity } from "./prepare-activity.ts";
import { placeLabel, poolNameProblem, poolStatusLabels } from "./prepare-labels.ts";
import { useCreatePools } from "./prepare-queries.ts";
import { type BackOut, StepCard } from "./step-card.tsx";

const keyOf = (pool: Pick<PreparationPool, "partition">) => String(pool.partition);

const statusTones: Record<PreparationPool["status"], BadgeTone> = {
  waiting: "neutral",
  creating: "info",
  created: "success",
  failed: "danger",
};

function PoolStatus({ pool }: { readonly pool: PreparationPool }) {
  return (
    <span className="flex flex-col items-start gap-1">
      <Badge tone={statusTones[pool.status]}>
        {pool.status === "creating" && <Icon name="loader-circle" size={14} className="animate-spin" />}
        {poolStatusLabels[pool.status]}
      </Badge>
      {pool.status === "failed" && pool.message !== null && <span className="type-body-sm font-mono text-danger-fg">{pool.message}</span>}
    </span>
  );
}

/** Back to Partitions, offered while no pool is created. */
export interface PoolsBack {
  readonly onBack: () => void;
  readonly running: boolean;
  /** Why going back failed, or null. */
  readonly failure: string | null;
}

export interface PoolsStepProps {
  readonly preparation: DiskPreparation;
  readonly backOut: BackOut;
  readonly back: PoolsBack;
}

/**
 * Pools: one Single Pool per Partition, or one on the Whole disk, each named as the user types, checked against the ZFS
 * rules and the pools on this host. Create pools makes each in turn; a row shows how its creation went, and Try again
 * sends only the ones not created yet.
 */
export function PoolsStep({ preparation, backOut, back }: PoolsStepProps) {
  const create = useCreatePools(preparation.busId);
  const activity = stepActivity(preparation, "pools", create);
  const [names, setNames] = useState<Record<string, string>>(() =>
    Object.fromEntries(preparation.pools.map((pool) => [keyOf(pool), pool.name ?? ""])),
  );
  const [tried, setTried] = useState(false);

  const nameOf = (pool: PreparationPool) =>
    pool.status === "created" ? (pool.name ?? "") : (names[keyOf(pool)] ?? pool.name ?? "").trim();
  const open = preparation.pools.filter((pool) => pool.status !== "created");
  const problemOf = (pool: PreparationPool): string | null => {
    if (pool.status === "created") return null;
    const name = nameOf(pool);
    if (name === "") return tried ? "Enter a pool name." : null;
    const others = preparation.pools.filter((other) => other !== pool).map(nameOf);
    return poolNameProblem(name, preparation.takenPoolNames, others);
  };
  const failed = preparation.pools.some((pool) => pool.status === "failed");
  const started = failed || create.isPending || preparation.pools.some((pool) => pool.status !== "waiting");
  const canGoBack = !activity.running && preparation.pools.every((pool) => pool.status === "waiting" || pool.status === "failed");

  const submit = () => {
    setTried(true);
    if (open.length === 0) return;
    if (open.some((pool) => nameOf(pool) === "" || problemOf(pool) !== null)) return;
    create.mutate({ pools: open.map((pool) => ({ partition: pool.partition, name: nameOf(pool) })) });
  };

  const columns: DataTableColumn<PreparationPool>[] = [
    {
      key: "place",
      header: "Partition",
      render: (pool) => (
        <span className="flex flex-col">
          <span className="type-body text-fg-1">{placeLabel(pool.partition)}</span>
          <span className="type-caption text-fg-3">{formatSize(pool.sizeBytes)}</span>
        </span>
      ),
    },
    {
      key: "name",
      header: "Pool name",
      wrap: true,
      render: (pool) => {
        const problem = problemOf(pool);
        return (
          <Input
            aria-label={`Pool name for ${placeLabel(pool.partition)}`}
            inputClassName="font-mono"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            value={pool.status === "created" ? (pool.name ?? "") : (names[keyOf(pool)] ?? "")}
            readOnly={pool.status === "created"}
            disabled={activity.running}
            onChange={(event) => setNames((current) => ({ ...current, [keyOf(pool)]: event.target.value }))}
            {...(problem === null ? {} : { error: problem })}
          />
        );
      },
    },
    { key: "layout", header: "Layout", render: () => "Single" },
    ...(started ? [{ key: "status", header: "Status", wrap: true, render: (pool: PreparationPool) => <PoolStatus pool={pool} /> }] : []),
  ];

  // A refusal before any pool was made (`name-taken`, `invalid-name`): the request's own error.
  const refused = create.isError && !(create.error instanceof ApiError && create.error.status === 502) && !activity.running;

  return (
    <StepCard
      step="pools"
      backOut={backOut}
      actions={
        <>
          {canGoBack && (
            <Button variant="secondary" loading={back.running} onClick={back.onBack}>
              Back
            </Button>
          )}
          <Button loading={activity.running} disabled={open.length === 0 || back.running} onClick={submit}>
            {failed ? "Try again" : "Create pools"}
          </Button>
        </>
      }
    >
      <DataTable columns={columns} rows={[...preparation.pools]} rowKey={keyOf} density="compact" caption="Pools" />
      <Disclosure title="Pool defaults">
        Each pool is a Single pool made with ashift 12 (4K sectors), lz4 compression and access time off. You can change compression and
        access time later in its root dataset's properties.
      </Disclosure>
      {activity.failure !== null && !failed && (
        <Alert tone="danger" title="Couldn't create the pools">
          <span className="font-mono">{activity.failure}</span>
        </Alert>
      )}
      {failed && !activity.running && (
        <Alert tone="danger" title="Some pools weren't created">
          Try again creates only the ones that failed; the pools already created stay.
        </Alert>
      )}
      {back.failure !== null && (
        <Alert tone="danger" title="Couldn't go back to Partitions">
          {back.failure}
        </Alert>
      )}
      {refused && (
        <Alert tone="danger" title="Couldn't create the pools">
          {errorMessage(create.error)}
        </Alert>
      )}
    </StepCard>
  );
}
