import type { ConfirmationOperation, ConfirmationPreview, DatasetDestroyPreview } from "@notlost/contracts";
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
      <p className="m-0 flex justify-between border-t border-solid border-border-subtle pt-2 type-body-sm">
        <span className="text-fg-2">Space freed</span>
        <strong className="text-fg-1">{formatSize(preview.reclaimBytes)}</strong>
      </p>
    </>
  );
}

/** What goes for each operation, as its preview says it; a later operation adds its entry here. */
export const confirmationPreviews: { readonly [Operation in ConfirmationOperation]: (preview: PreviewOf<Operation>) => React.ReactNode } = {
  "dataset.destroy": (preview) => <DatasetDestroyBody preview={preview} />,
};

/** Renders the preview by its operation. */
export function renderConfirmationPreview(preview: ConfirmationPreview): React.ReactNode {
  const render = confirmationPreviews[preview.operation] as (preview: ConfirmationPreview) => React.ReactNode;
  return render(preview);
}
