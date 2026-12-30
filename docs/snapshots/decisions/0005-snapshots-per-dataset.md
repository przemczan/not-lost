# 0005: Snapshots per dataset

Snapshots are taken and kept per dataset, as sanoid did, instead of one recursive snapshot of the whole pool. After a successful run NotLost snapshots the dataset holding the job's destination and every dataset below it. Each dataset has its own snapshots and its own retention, inherited from its parent until it is given one. Disk › Snapshots lists and acts on the whole disk or on one dataset, and other tools' snapshots can be protected and removed after a confirmation. Decided with the user on 7 December 2026.

> Superseded in part by [0006](0006-snapshots-on-a-pool.md): where this says "disk" for what holds snapshots, a retention policy, a queue or a scope, read **pool**; the disk's policy is the pool's, and the whole-disk scope is the whole-pool scope.

> Amended by [0007](0007-automatic-snapshots-per-job.md): a job can turn automatic snapshots off; its runs then take no snapshot and prune nothing.

This amends [0001](0001-engine-creation-and-naming.md) (what is snapshotted, and "only touches `notlost-`"), [0002](0002-retention-and-pruning.md) (retention per disk, `destroy -r`), [0003](0003-protection-and-removal.md) (`hold -r`, `destroy -r`, the `not-notlost` refusal) and [0004](0004-scope-versions-and-failures.md) (the list grouped by name only). Browsing a dataset on its own is [browse 0006](../../browse/decisions/0006-dataset-scope.md).

## Context

On the user's NAS pool `external-backup` the root dataset holds 104K and the data is in the child datasets `backups`, `multimedia`, `music` and `pve`. The old sanoid `autosnap_*` snapshots exist only on those children, each with its own times and kinds (yearly, monthly, daily) ([sanoid](../research/sanoid.md)). NotLost took `zfs snapshot -r <pool>@<name>`, so every dataset got the same name at the same time, under one policy per disk. That can't express one dataset's own history, such as yearly points for `backups`, and a snapshot name that the root dataset doesn't hold can't be browsed.

## Options weighed

- Which datasets: every dataset of the pool; the dataset holding each job's destination and those below it; a choice per dataset by the user.
- Whole-disk snapshot: keep it next to per-dataset ones; drop it.
- Retention: per disk as now; per dataset with inheritance from the parent; per dataset with no inheritance.
- List and actions: grouped by name only; a scope of the whole disk or one dataset.
- Other tools' snapshots: listed with no actions; protect and remove after a confirmation.

## Decision

### Snapshot target

- A **snapshot target** is the set of datasets a snapshot covers and why they were chosen: one dataset, always taken recursively over the datasets below it, and a source. v1 has one source, `job`: the target of a run of that job.
- A job's target is the dataset that holds its destination, worked out at run time: the deepest **mounted filesystem** whose mountpoint contains `<root dataset's mountpoint>/<destination>`, compared by path parts, never as a text prefix. A dataset that isn't mounted, or has `canmount=off`, doesn't hold anything on disk and is passed over. A destination in the root dataset's own folders gives the root dataset, so the run snapshots the whole pool.
- The target is worked out after the copy, from `zfs list` of the pool, never from a stored value, so a dataset created or remounted since the job was saved counts. If no mounted dataset holds the destination, no snapshot is taken and the run gets the `snapshot-failed` warning.
- Working out a target is its own unit in the Snapshots module, apart from taking, pruning and listing. Those take a target's dataset, never a job. A later whole-disk or manual target, such as a schedule for a dataset outside every job, adds a source without changing them.
- The run stores the target's dataset beside the snapshot's name, so Run shows `dataset@name`.

### Taking a snapshot

- There is no whole-disk snapshot: each dataset has its own snapshots, names and times.
- An automatic snapshot runs `zfs snapshot -r <dataset>@notlost-auto-<UTC time>` on the run's target, as one atomic command, inside the run's lease. A dry, failed or cancelled run takes none ([0001](0001-engine-creation-and-naming.md)).
- A manual snapshot is taken on a dataset the user picks, with an optional label, as `zfs snapshot -r [-o notlost:label=<label>] <dataset>@notlost-manual-<UTC time>`. Picking the root dataset covers the whole pool, which is the user's explicit choice; NotLost never does it on its own.
- One command gives every dataset of the target the same name. That name is then kept or pruned on each dataset by its own policy, so it may later survive on some of them and not on others.
- Names and kinds are as in [0001](0001-engine-creation-and-naming.md). A name is unique per dataset, not per pool. Existing recursive `notlost-*` snapshots need no migration: they are per-dataset snapshots that share a name.

### Retention per dataset

- A **retention policy** has four counts: days `D`, weeks `W`, months `M` and **years** `Y`, each 0 to 999, at least one of them 1 or more. Years keep the newest automatic snapshot of each of the last `Y` UTC calendar years that hold one, year 1 being the newest candidate's; the other three are as in [0002](0002-retention-and-pruning.md).
- The **disk's policy** defaults to 7, 4, 6 and 0. Disks added before this decision get `Y` = 0, so nothing they keep changes.
- Any dataset may have **its own policy**, stored by the disk and the dataset's path below the pool (`backups`, `backups/photos`). The root dataset has none of its own: its policy is the disk's.
- A dataset's **effective policy** is its own; without one, its nearest parent's own; without any, the disk's. A policy is inherited whole, never count by count.
- A stored policy for a dataset that no longer exists is ignored. If a dataset of that name comes back, it applies again.
- The disk's policy can be edited while the disk is asleep. A dataset's own policy needs the disk awake, since the dataset must be listed to be chosen.
- Saving a disk or dataset policy, or setting a dataset back to its parent's, compares the edited dataset's effective policy before and after. Any count going down needs confirmation, as in [0002](0002-retention-and-pruning.md): the server answers 409 `confirmation-required` without `confirmLowering`. The dialog lists every `dataset@name` the next prune would remove in the edited dataset and in each dataset below it that inherits its policy, and the space freed.

### Pruning per dataset

- Pruning runs right after a run's automatic snapshot, over the datasets of that run's target only: every dataset that has just been given a snapshot. A dataset outside the target isn't pruned, so a dataset whose job stopped running keeps its automatic history instead of losing it as it ages.
- For each of those datasets, its candidates are its own `notlost-auto-` snapshots without a hold of any tag that aren't being viewed. Its effective policy keeps the newest candidate of each period, as in [0002](0002-retention-and-pruning.md), and the rest go.
- The dry run comes first: `zfs destroy -nvp <dataset>@<name>` per snapshot, then one `zfs destroy -nvp <dataset>@<a>,<b>,…` per dataset over the ones that passed. The space freed is the sum of those, since datasets share no blocks.
- Each snapshot is then destroyed with its own `zfs destroy <pool/dataset>@<name>`, one after another inside the per-disk queue. Destroy never uses `-r` or `-R`.
- At most 500 `dataset@name` go per prune, oldest first; the rest wait for the next prune. A failure is logged for its snapshot and pruning goes on. Manual, held, being-viewed and Other snapshots are never pruned.

### Listing by scope

- Disk › Snapshots has a **scope**: the whole disk, or one dataset. Both read one `zfs list -Hp -t snapshot -r` of the pool ([0004](0004-scope-versions-and-failures.md)).
- **Whole disk** lists one row per name across the pool's datasets, as now, with the datasets that hold it. Created is the earliest creation, and the label is the shallowest dataset's. Used and Referenced are summed, and being viewed means on any dataset. Protection is Protected when every dataset holding the name has the `notlost` hold, **Partly protected** when only some do, "Another tag" when none has `notlost` but some are held by other tags, and none otherwise.
- **A dataset** lists only that dataset's own snapshots, not those of the datasets below it: one row per name, with its own figures and holds.
- Filesystems and volumes can both be chosen as a dataset. A volume's snapshots are listed and can be acted on, but not browsed ([browse 0006](../../browse/decisions/0006-dataset-scope.md)).

### Actions by scope

- Take snapshot, Protect, Unprotect and Remove act on `dataset@name` targets: in the whole-disk scope, a name means every dataset that holds it; in a dataset scope, that dataset only. At most 500 targets per request.
- **Protect** runs `zfs hold notlost <dataset>@<name>` and **Unprotect** runs `zfs release notlost <dataset>@<name>`, one per target and never `-r`. A target that already has `notlost` is passed over by Protect, and one without it by Unprotect.
- **Remove** is refused before any `zfs` call, for each target: `not-found`, `protected` (any hold, of any tag) and `being-viewed`. The dry run's own refusal, such as a clone, is `zfs-refused` with ZFS's message. In the whole-disk scope a name is removed on all its datasets or not at all: one refused target refuses the name, and the user can still remove it dataset by dataset. Each target is destroyed with its own `zfs destroy <dataset>@<name>`, never `-r` or `-R`.
- Every protect, unprotect and remove request, and every prune, writes one audit entry that names each `dataset@name` and its result ([0003](0003-protection-and-removal.md)).

### Other snapshots

- A snapshot whose name isn't a NotLost name (`autosnap_*` and the like) is **Other**. It is listed on the datasets that hold it, and browsable.
- The user may protect, unprotect and remove Other snapshots. A request that touches any Other target must carry `confirmOther: true`, or the server answers 409 `confirmation-required` before any `zfs` call. The confirmation names each Other snapshot and says it wasn't made by NotLost, and that a hold also stops the tool that made it from removing it.
- Retention never prunes Other snapshots. This replaces "the app only prunes and removes `notlost-` snapshots" ([0001](0001-engine-creation-and-naming.md)) and the `not-notlost` refusal ([0003](0003-protection-and-removal.md)).

### Being viewed

- Browse records what is being viewed as `dataset@name`: each dataset it listed or downloaded from in a snapshot view ([browse 0006](../../browse/decisions/0006-dataset-scope.md)). Prune and Remove skip or refuse only those targets.

### Shapes

These are the contract shapes for the implementation. Field names follow `packages/contracts`.

- `GET /api/disks/:diskId/datasets` → `{ datasets: DatasetSummary[] }`, in `zfs list` order (parents before children); 409 `asleep`. `DatasetSummary` is `{ name, path, type: "filesystem" | "volume", mountpoint: string | null, browsable, snapshotCount, retention: { source: "own" | "parent" | "disk", from: string | null, policy }, jobs: { id, name }[] }`. `name` is the full ZFS name; `path` is the part below the pool, `""` for the root; `from` is the dataset the policy comes from, null for the disk's; `jobs` are the jobs whose last run targeted it.
- `GET /api/disks/:diskId/snapshots?dataset=` → `{ scope: { dataset: string | null }, snapshots: SnapshotSummary[] }`. Without `dataset` it is the whole disk. `SnapshotSummary` gains `datasets: string[]`, the full names holding it, shallowest first, one in a dataset scope; `protection` gains `partly-protected`.
- `POST /api/disks/:diskId/snapshots` → body `{ dataset, label? }`, `dataset` required.
- `POST /api/disks/:diskId/snapshots/{removal-preview,remove,protect,unprotect}` → body `{ dataset?, names, confirmOther? }`. Results and the preview's `removable` and `refused` carry `{ dataset, name, … }` per target, and the preview lists `others`, the Other names in the request, for the dialog. The `not-notlost` reason goes.
- `GET /api/disks/:diskId/retention` → `{ disk: RetentionPolicy, datasets: { path, policy }[] }`, the disk's and the datasets' own; works asleep.
- `PUT /api/disks/:diskId/retention` → the disk's policy, `{ days, weeks, months, years, confirmLowering? }`.
- `PUT /api/disks/:diskId/retention/dataset` → `{ dataset, policy: RetentionPolicy | null, confirmLowering? }`; null sets it back to its parent's. 409 `asleep`.
- `POST /api/disks/:diskId/retention/preview` → `{ dataset?, policy: RetentionPolicy | null }` → `wouldRemove` items gain `dataset`.
- `RetentionPolicy` gains `years`; `DEFAULT_RETENTION` is `{ days: 7, weeks: 4, months: 6, years: 0 }`.
- Storage: `disks.retention_years` (integer, not null, default 0); a `dataset_retention` table keyed by `(disk_id, dataset_path)` with the four counts and timestamps, deleted with its disk; `sync_runs.snapshot_dataset` (nullable text). One new Drizzle migration ([platform 0010](../../platform/decisions/0010-persistence.md)).

## Consequences

- Each dataset keeps the history its own policy asks for, such as years for `backups` and days for `pve`, and sanoid's old snapshots can be browsed and cleaned up from NotLost.
- Old recursive `notlost-auto-` snapshots on datasets outside every job's target, such as the root dataset, are no longer pruned. They stay listed and can be removed by hand.
- A job whose destination moves to another dataset leaves its old dataset's automatic snapshots in place, unpruned, for the same reason.
- The whole-disk list may show many rows for Other snapshots, one per name. The dataset scope is the way to work with them.
- The helper's snapshot operations take a dataset instead of a pool, and accept Other names for hold, release and destroy ([helper-spec](../../platform/helper-spec.md)).
