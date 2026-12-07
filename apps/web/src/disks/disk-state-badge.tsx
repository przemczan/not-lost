import type { DiskState } from "@notlost/contracts";
import { Badge } from "@notlost/design-system";
import { stateBadge } from "./disk-labels.ts";

/** The State badge of a disk: its problem or its power state, with a note when the pool is not imported. */
export function DiskStateBadge({ state }: { readonly state: DiskState }) {
  const { label, tone, note } = stateBadge(state);
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Badge tone={tone} dot>
        {label}
      </Badge>
      {note !== null && <span className="type-caption text-fg-3">{note}</span>}
    </span>
  );
}
