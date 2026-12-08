import type { DatasetSummary } from "@notlost/contracts";
import { SelectMenu, type SelectMenuOption } from "@notlost/design-system";
import { datasetLabel } from "./browse-labels.ts";

/** The Whole pool option's value: a dataset's name is never empty. */
const WHOLE_POOL = "";

const snapshotCount = (count: number) => `${count.toLocaleString("en-GB")} ${count === 1 ? "snapshot" : "snapshots"}`;

/**
 * Whole pool, then the datasets that can be a browse scope, parents first. The scope shown stays an option while the
 * list loads, or when it is no longer browsable, so the picker still names it.
 */
function scopeOptions(dataset: string | undefined, datasets: DatasetSummary[] | undefined): SelectMenuOption[] {
  const browsable = (datasets ?? []).filter((item) => item.browsable);
  const options: SelectMenuOption[] = [
    { value: WHOLE_POOL, label: "Whole pool", description: "Every dataset, from the pool's root" },
    ...browsable.map((item) => ({ value: item.name, label: datasetLabel(item.name), description: snapshotCount(item.snapshotCount) })),
  ];
  if (dataset !== undefined && !browsable.some((item) => item.name === dataset))
    options.push({ value: dataset, label: datasetLabel(dataset) });
  return options;
}

interface ScopePickerProps {
  /** The dataset browsed, by its full name; undefined is the whole pool. */
  readonly dataset: string | undefined;
  /** The pool's datasets; undefined while they load or when they couldn't. */
  readonly datasets: DatasetSummary[] | undefined;
  readonly onChange: (dataset: string | undefined) => void;
}

/** The Scope picker: the whole pool, or one dataset by its path below the pool (browse 0006). */
export function ScopePicker({ dataset, datasets, onChange }: ScopePickerProps) {
  return (
    <SelectMenu
      aria-label="Scope"
      className="w-52"
      options={scopeOptions(dataset, datasets)}
      value={dataset ?? WHOLE_POOL}
      onChange={(value) => onChange(value === WHOLE_POOL ? undefined : value)}
    />
  );
}
