import { Link } from "react-router";
import { MISSING_VALUE } from "../ui/index.ts";
import { formatRetention, formatRetentionCounts, listOfNames } from "./snapshot-labels.ts";
import { useRetention } from "./snapshot-queries.ts";

/** The accessible name of the Retention link while the policy isn't known, whose only text is an em dash. */
export const RETENTION_UNKNOWN_LINK_NAME = "Retention not loaded, open Snapshots";

export const snapshotsPath = (diskId: string) => `/disks/${encodeURIComponent(diskId)}/snapshots`;

/** The disk's retention ("7 days, 4 weeks, 6 months"), linking to Disk › Snapshots; an em dash until it loads. */
export function RetentionLink({ diskId, poolId }: { readonly diskId: string; readonly poolId: string | null }) {
  const retention = useRetention(poolId);
  const settings = retention.data;
  if (settings === undefined) {
    return (
      <Link to={snapshotsPath(diskId)} aria-label={RETENTION_UNKNOWN_LINK_NAME}>
        {MISSING_VALUE}
      </Link>
    );
  }
  return <Link to={snapshotsPath(diskId)}>{formatRetention(settings.disk)}</Link>;
}

/**
 * Disk › Settings' Retention, read-only: the disk's policy with every count ("7 days, 4 weeks, 6 months, 0 years"),
 * which datasets have their own, and Edit in Snapshots (snapshots 0005). An em dash until it loads.
 */
export function RetentionSummary({ diskId, poolId }: { readonly diskId: string; readonly poolId: string | null }) {
  const retention = useRetention(poolId);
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
      <Link to={snapshotsPath(diskId)}>Edit in Snapshots</Link>
    </span>
  );
}
