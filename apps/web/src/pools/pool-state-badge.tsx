import type { PoolSummary } from "@notlost/contracts";
import { Badge } from "@notlost/design-system";
import { poolStateBadge } from "./pool-labels.ts";

/** The Pool's state badge: Read-only, else its problem, else Resilvering, Degraded, Imported or Not imported. */
export function PoolStateBadge({ pool }: { readonly pool: Pick<PoolSummary, "problem" | "readOnly" | "scan" | "state"> }) {
  const { label, tone } = poolStateBadge(pool);
  return (
    <Badge tone={tone} dot>
      {label}
    </Badge>
  );
}
