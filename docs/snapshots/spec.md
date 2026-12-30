# Snapshots spec

What NotLost v1 does with ZFS snapshots in the pools on the USB disks. Read it for the agreed scope and behaviour; open points are in the [README](README.md).

## v1 scope

- List a pool's snapshots, NotLost's and others', with their protection, for the whole pool or one dataset ([0003](decisions/0003-protection-and-removal.md), [0004](decisions/0004-scope-versions-and-failures.md), [0005](decisions/0005-snapshots-per-dataset.md), [0006](decisions/0006-snapshots-on-a-pool.md)).
- Take a snapshot automatically after each successful run, unless the job has automatic snapshots off ([0007](decisions/0007-automatic-snapshots-per-job.md)), of the dataset holding the job's destination and those below it, and by hand on a chosen dataset with an optional label ([0001](decisions/0001-engine-creation-and-naming.md), [0005](decisions/0005-snapshots-per-dataset.md)).
- Keep automatic snapshots by counts of days, weeks, months and years, per pool and per dataset, pruned by the app ([0002](decisions/0002-retention-and-pruning.md), [0005](decisions/0005-snapshots-per-dataset.md), [0006](decisions/0006-snapshots-on-a-pool.md)).
- Protect and unprotect snapshots, and remove unprotected ones, several at once, other tools' snapshots included after a confirmation ([0003](decisions/0003-protection-and-removal.md), [0005](decisions/0005-snapshots-per-dataset.md)).

## Behaviour

- **Engine**: the app runs `zfs` through the root helper. sanoid is not used.
- **Snapshot target**: after a successful run, the deepest mounted dataset whose mountpoint holds the job's destination, worked out at run time, and every dataset below it. No other dataset gets automatic snapshots. There is no whole-pool snapshot.
- **Names**: `notlost-auto-<UTC time>` and `notlost-manual-<UTC time>`, taken with `zfs snapshot -r <dataset>@<name>`: one name for the target's datasets, atomically. Every other name is Other.
- **When**: after a successful run, not after a dry run, a failed or a cancelled one. Manual snapshots need the pool imported.
- **Automatic snapshots off**: a setting of each job, on by default. With it off, a successful run takes no snapshot, prunes nothing and has no warning; its log says so. The job's snapshots already taken stay until removed by hand, and another job whose target covers the same dataset still snapshots and prunes it ([0007](decisions/0007-automatic-snapshots-per-job.md)).
- **Retention**: days, weeks, months and years, defaults 7, 4, 6 and 0 for the pool. A dataset uses its own policy, else its nearest parent's, else the pool's. The newest automatic snapshot of each period is kept. Renaming a dataset moves its policy, and those of the datasets below it, to the new path; destroying it deletes them ([devices 0008](../devices/decisions/0008-datasets-create-rename-destroy.md)). A zvol's policy follows its rename and destroy the same way ([devices 0010](../devices/decisions/0010-zvols.md)).
- **Pruning**: after each automatic snapshot, per dataset of that run's target, one `zfs destroy <dataset>@<name>` at a time, never `-r` or `-R`, at most 500 per prune. Manual, held, being-viewed and Other snapshots are never pruned. Lowering a count shows what would go and asks first.
- **Scope**: a pool's Snapshots list shows the whole pool, one row per name with the datasets holding it, or one dataset's own snapshots. Take, Protect, Unprotect and Remove act on the scope: every dataset holding a name, or the one dataset.
- **Protection**: a ZFS hold tagged `notlost` on each `dataset@name`; a held snapshot is not pruned and not removable.
- **Removal**: dry-run list and space freed in the confirmation, audit-logged, never `-r` or `-R`; a snapshot with a clone, or one being viewed, is refused. In the whole-pool scope a name goes on all its datasets or not at all.
- **Other snapshots** (`autosnap_*` and the like): listed and browsable on their own dataset; protect, unprotect and remove only after a confirmation that says NotLost didn't make them.
- **Versions**: OpenZFS 2.1 or later, `zfs list -Hp` text only.
- **Failures**: shown per snapshot with ZFS's message; a failed automatic snapshot or prune marks the run with a warning and does not fail it.
- **Not in v1**: rollback, clone, scheduled snapshots, snapshots of datasets outside every job's target unless taken by hand.

## Terms

- **Snapshot**: a ZFS snapshot of one dataset or zvol of a pool. One `zfs snapshot -r` gives the same name to a dataset and those below it.
- **Snapshot target**: the dataset a snapshot is taken on, with the datasets below it, and why it was chosen. In v1, a job's target: the dataset holding its destination.
- **Automatic / manual / Other snapshot**: taken by the app after a run, taken by the user, or made by another tool.
- **Retention policy**: how many days, weeks, months and years of automatic snapshots a dataset keeps.
- **Effective policy**: the policy a dataset is pruned by: its own, else its nearest parent's, else the pool's.
- **Scope**: what a pool's Snapshots and Files show: the **Whole pool**, or one dataset.
- **Protected**: holding a ZFS hold tagged `notlost`. In the whole-pool scope, **Partly protected** when only some of a name's datasets hold it.
