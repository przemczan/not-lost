import type { RunSummary } from "@notlost/contracts";
import { Badge } from "@notlost/design-system";
import { NewBadge } from "../ui/index.ts";
import { runStatusBadge } from "./sync-labels.ts";

export interface RunStatusBadgeProps {
  run: Pick<RunSummary, "status" | "warning" | "dryRun" | "notice">;
  /** Shows the New badge of an unseen notice beside the status. Default true. */
  showNew?: boolean;
}

/** A run's status, with Dry run and New badges beside it. */
export function RunStatusBadge({ run, showNew = true }: RunStatusBadgeProps) {
  const { label, tone } = runStatusBadge(run);
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Badge tone={tone} dot>
        {label}
      </Badge>
      {run.dryRun && (
        <Badge tone="neutral" size="sm">
          Dry run
        </Badge>
      )}
      {showNew && run.notice && <NewBadge />}
    </span>
  );
}
