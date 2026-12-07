import type { IconName } from "@notlost/design-system";
import { PlaceholderPage } from "../ui/index.ts";
import { DiskAsleepCard } from "./disk-asleep-card.tsx";
import { useDisk } from "./disk-layout.tsx";

/** A tab a later Task builds. With `needsAwake` an asleep disk shows Wake disk instead. */
function DiskTabPlaceholder(props: { title: string; description: string; icon: IconName; needsAwake?: string }) {
  const disk = useDisk();
  if (props.needsAwake !== undefined && disk.state.power === "asleep") return <DiskAsleepCard disk={disk} what={props.needsAwake} />;
  return <PlaceholderPage title={props.title} description={props.description} icon={props.icon} />;
}

export function DiskJobsPage() {
  return <DiskTabPlaceholder title="Sync jobs" description="The jobs that copy to this disk." icon="refresh-cw" />;
}

export function DiskSnapshotsPage() {
  return <DiskTabPlaceholder title="Snapshots" description="The disk's snapshots." icon="scroll-text" needsAwake="list its snapshots" />;
}

export function DiskFilesPage() {
  return <DiskTabPlaceholder title="Files" description="Browse the disk's files." icon="folder-open" needsAwake="browse its files" />;
}
