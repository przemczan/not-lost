import type { PoolDetail } from "@notlost/contracts";
import { Card, DescriptionList } from "@notlost/design-system";
import { Link } from "react-router";
import { partitionLabel } from "../disks/index.ts";
import { RetentionSummary } from "../snapshots/index.ts";
import { diskPath } from "../sync/index.ts";
import { MISSING_VALUE } from "../ui/index.ts";
import { layoutLabels } from "./pool-labels.ts";
import { usePool } from "./pool-layout.tsx";

/** Each of the Pool's Disks as a link, with its Partition or Whole disk: "Backup A · Partition 2". */
function PoolDisks({ pool }: { readonly pool: PoolDetail }) {
  if (pool.members.length === 0) return MISSING_VALUE;
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {pool.members.map((member, index) => {
        const place = partitionLabel(member);
        return (
          <li key={member.vdevGuid ?? member.diskId ?? index}>
            {member.diskId === null ? (
              <span>{member.diskLabel ?? "Disk not added"}</span>
            ) : (
              <Link to={diskPath(member.diskId)}>{member.diskLabel ?? member.diskId}</Link>
            )}
            {place !== null && <span className="text-fg-3"> · {place}</span>}
          </li>
        );
      })}
    </ul>
  );
}

/** `/pools/:poolId/settings`: the Pool's identity and its retention; destroying the Pool adds its card below. */
export function PoolSettingsPage() {
  const { pool } = usePool();
  return (
    <div className="flex flex-col gap-4">
      <Card title="Identity" subtitle="How ZFS knows this pool. These can't be changed.">
        <DescriptionList
          items={[
            { label: "Name", value: pool.name, mono: true },
            { label: "GUID", value: pool.guid, mono: true },
            { label: "Layout", value: layoutLabels[pool.layout] },
            { label: "Disks", value: <PoolDisks pool={pool} /> },
          ]}
        />
      </Card>
      <Card title="Retention" subtitle="How many snapshots the pool keeps.">
        <RetentionSummary pool={pool} />
      </Card>
    </div>
  );
}
