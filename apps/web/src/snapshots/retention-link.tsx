import type { PoolSummary } from "@notlost/contracts";
import { Link } from "react-router";
import { MISSING_VALUE } from "../ui/index.ts";
import { formatRetentionCounts, listOfNames } from "./snapshot-labels.ts";
import { useRetention } from "./snapshot-queries.ts";

/** `/pools/:poolId/snapshots`: Pool › Snapshots. */
export const snapshotsPath = (poolId: string) => `/pools/${encodeURIComponent(poolId)}/snapshots`;

/**
 * Pool › Settings' Retention, read-only: the Pool's policy with every count ("7 days, 4 weeks, 6 months, 0 years"),
 * which datasets have their own, and Edit in Snapshots (snapshots 0005). An em dash until it loads.
 */
export function RetentionSummary({ pool }: { readonly pool: Pick<PoolSummary, "id"> }) {
  const retention = useRetention(pool.id);
  const settings = retention.data;
  const own = settings?.datasets.map((dataset) => dataset.path) ?? [];
  return (
    <span className="flex flex-col gap-0.5">
      <span>{settings === undefined ? MISSING_VALUE : formatRetentionCounts(settings.disk)}</span>
      {settings !== undefined && (
        <span className="type-caption text-fg-3">
          {own.length === 0
            ? "No dataset has its own."
            : `${own.length === 1 ? "1 dataset has its own" : `${own.length} datasets have their own`}: ${listOfNames(own)}`}
        </span>
      )}
      <Link to={snapshotsPath(pool.id)}>Edit in Snapshots</Link>
    </span>
  );
}
