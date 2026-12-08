import { PageHeader } from "@notlost/design-system";
import { Navigate, useLocation, useParams } from "react-router";
import { poolPath } from "../pools/index.ts";
import { PageLoading } from "../ui/index.ts";
import { onlyPoolOf, useDiskQuery } from "./disk-queries.ts";

/** The Disk tabs that moved to the Pool page (screens.md › Old addresses). */
export type MovedDiskTab = "jobs" | "snapshots" | "files";

/**
 * `/disks/:diskId/jobs`, `/snapshots` and `/files`: a replace to the same tab of the Disk's one Pool, keeping the query;
 * to the Disk page, where its Pools are listed, when it holds none or several, or isn't known.
 */
export function OldDiskTabRedirect({ tab }: { readonly tab: MovedDiskTab }) {
  const { diskId = "" } = useParams();
  const { search } = useLocation();
  const disk = useDiskQuery(diskId);

  if (disk.isPending) {
    return (
      <>
        <PageHeader title="Disk" />
        <PageLoading label="Loading disk…" />
      </>
    );
  }
  const only = disk.data === undefined ? null : onlyPoolOf(disk.data);
  const to = only === null ? `/disks/${encodeURIComponent(diskId)}` : `${poolPath(only.id, tab)}${search}`;
  return <Navigate to={to} replace />;
}
