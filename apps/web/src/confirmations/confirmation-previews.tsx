import type {
  ConfirmationOperation,
  ConfirmationPreview,
  DatasetDestroyPreview,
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

/** What goes for each operation, as its preview says it; a later operation adds its entry here. */
export const confirmationPreviews: { readonly [Operation in ConfirmationOperation]: (preview: PreviewOf<Operation>) => React.ReactNode } = {
  "dataset.destroy": (preview) => <DatasetDestroyBody preview={preview} />,
  "zvol.destroy": (preview) => <ZvolDestroyBody preview={preview} />,
  "zvol.resize": (preview) => <ZvolResizeBody preview={preview} />,
};

/** Renders the preview by its operation. */
export function renderConfirmationPreview(preview: ConfirmationPreview): React.ReactNode {
  if (preview.operation === "dataset.destroy") return confirmationPreviews["dataset.destroy"](preview);
  if (preview.operation === "zvol.destroy") return confirmationPreviews["zvol.destroy"](preview);
  return confirmationPreviews["zvol.resize"](preview);
}
