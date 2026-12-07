import type { IconName } from "@notlost/design-system";
import { DiskJobs } from "../sync/index.ts";
import { DiskSnapshots } from "../snapshots/index.ts";
import { PlaceholderPage } from "../ui/index.ts";
import { DiskAsleepCard } from "./disk-asleep-card.tsx";
import { useDisk } from "./disk-layout.tsx";

/** A tab a later Task builds. With `needsAwake` an asleep disk shows Wake disk instead. */
function DiskTabPlaceholder(props: { title: string; description: string; icon: IconName; needsAwake?: string }) {
  const disk = useDisk();
  if (props.needsAwake !== undefined && disk.state.power === "asleep") return <DiskAsleepCard disk={disk} what={props.needsAwake} />;
  return <PlaceholderPage title={props.title} description={props.description} icon={props.icon} />;
}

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

export function DiskFilesPage() {
  return <DiskTabPlaceholder title="Files" description="Browse the disk's files." icon="folder-open" needsAwake="browse its files" />;
}
