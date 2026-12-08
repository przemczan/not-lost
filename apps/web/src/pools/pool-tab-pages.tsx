import { PoolFiles } from "../browse/index.ts";
import { PoolSnapshots } from "../snapshots/index.ts";
import { PoolJobs } from "../sync/index.ts";
import { READ_ONLY_REASON } from "./pool-labels.ts";
import { usePool } from "./pool-layout.tsx";

/** `/pools/:poolId/jobs`: the jobs that copy to this Pool, and their schedule; no Run now while it is open read-only. */
export function PoolJobsPage() {
  const { pool, actions } = usePool();
  return <PoolJobs poolId={pool.id} runBlocked={actions.readOnly ? READ_ONLY_REASON : null} />;
}

/** `/pools/:poolId/snapshots?dataset=`: the Pool's snapshots, and how many are kept. */
export function PoolSnapshotsPage() {
  const { pool, actions } = usePool();
  return <PoolSnapshots pool={pool} actions={actions} />;
}

/** `/pools/:poolId/files?dataset=&snapshot=&path=&page=`: browse the Pool live or inside one snapshot. */
export function PoolFilesPage() {
  const { pool, actions } = usePool();
  return <PoolFiles pool={pool} actions={actions} />;
}
