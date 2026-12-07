import type { SnapshotSummary } from "@notlost/contracts";
import { Button, Icon, Menu, type MenuItem } from "@notlost/design-system";
import { formatTime } from "../ui/index.ts";

interface ViewMenuProps {
  /** The snapshot shown, by name; undefined is the live view. */
  readonly snapshot: string | undefined;
  /** The scope's snapshots, newest first; undefined while they load or when they couldn't. */
  readonly snapshots: SnapshotSummary[] | undefined;
  readonly snapshotsFailed: boolean;
  readonly onChange: (snapshot: string | undefined) => void;
}

/** One line per snapshot: its date, label and name. */
function snapshotItem(snapshot: SnapshotSummary): string {
  return [formatTime(snapshot.createdAt), snapshot.label, snapshot.name].filter((part) => part !== null).join(" · ");
}

function snapshotItems({ snapshots, snapshotsFailed, onChange }: ViewMenuProps): MenuItem[] {
  if (snapshots === undefined) return [{ label: snapshotsFailed ? "Couldn't load the snapshots" : "Loading snapshots…", disabled: true }];
  if (snapshots.length === 0) return [{ label: "No snapshots yet", disabled: true }];
  return snapshots.map((snapshot) => ({ label: snapshotItem(snapshot), onSelect: () => onChange(snapshot.name) }));
}

/** The View menu: Live, or one snapshot. */
export function ViewMenu(props: ViewMenuProps) {
  const current =
    props.snapshot === undefined ? "Live" : (props.snapshots?.find((item) => item.name === props.snapshot)?.label ?? props.snapshot);
  return (
    <Menu
      trigger={
        <Button variant="secondary" iconRight={<Icon name="chevron-down" size={14} />}>
          View: {current}
        </Button>
      }
      width={420}
      items={[
        { label: "Live", icon: <Icon name="hard-drive" size={14} />, onSelect: () => props.onChange(undefined) },
        { divider: true },
        { heading: "Snapshots" },
        ...snapshotItems(props),
      ]}
    />
  );
}
