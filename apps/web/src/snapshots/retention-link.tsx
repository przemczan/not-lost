import { Link } from "react-router";
import { MISSING_VALUE } from "../ui/index.ts";
import { formatRetention } from "./snapshot-labels.ts";
import { useRetention } from "./snapshot-queries.ts";

/** The accessible name of the Retention link while the policy isn't known, whose only text is an em dash. */
export const RETENTION_UNKNOWN_LINK_NAME = "Retention not loaded, open Snapshots";

export const snapshotsPath = (diskId: string) => `/disks/${encodeURIComponent(diskId)}/snapshots`;

/** The disk's retention ("7 days, 4 weeks, 6 months"), linking to Disk › Snapshots; an em dash until it loads. */
export function RetentionLink({ diskId }: { readonly diskId: string }) {
  const retention = useRetention(diskId);
  const policy = retention.data;
  if (policy === undefined) {
    return (
      <Link to={snapshotsPath(diskId)} aria-label={RETENTION_UNKNOWN_LINK_NAME}>
        {MISSING_VALUE}
      </Link>
    );
  }
  return <Link to={snapshotsPath(diskId)}>{formatRetention(policy)}</Link>;
}
