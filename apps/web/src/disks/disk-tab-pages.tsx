import { DiskFiles } from "../browse/index.ts";
import { DiskJobs } from "../sync/index.ts";
import { DiskSnapshots } from "../snapshots/index.ts";
import { useDisk } from "./disk-layout.tsx";

/** `/disks/:diskId/jobs`: the jobs that copy to this disk. */
export function DiskJobsPage() {
  const disk = useDisk();
  return <DiskJobs diskId={disk.id} />;
}

/** `/disks/:diskId/snapshots`: the disk's snapshots, and how many are kept. */
export function DiskSnapshotsPage() {
  const disk = useDisk();
  return <DiskSnapshots disk={disk} />;
}

/** `/disks/:diskId/files?snapshot=&path=&page=`: browse the pool live or inside one snapshot. */
export function DiskFilesPage() {
  const disk = useDisk();
  return <DiskFiles disk={disk} />;
}
