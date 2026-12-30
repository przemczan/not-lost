# Snapshots

Listing, creating, removing and retaining ZFS snapshots in the pools on the USB disks, per dataset. Read it for the domain's decisions and open questions.

## Links

- [Spec](spec.md)
- [Research: nas-sync](research/nas-sync.md): how the reference tool creates, lists and removes snapshots.
- [Research: ZFS snapshots](research/zfs-snapshots.md): create, list, destroy and hold with `zfs`, JSON output and version needs.
- [Research: sanoid](research/sanoid.md): how sanoid creates, prunes and is configured, and what an app owning the policy involves.

## Decisions

- [0001: Engine, creation and naming](decisions/0001-engine-creation-and-naming.md): the app uses `zfs` itself, no sanoid; a snapshot after each successful run and on request; `notlost-` names. Amended by 0005 and 0007, superseded in part by 0006.
- [0002: Retention and pruning](decisions/0002-retention-and-pruning.md): counts of days, weeks and months; pruning by the app after each automatic snapshot. Amended by 0005, superseded in part by 0006.
- [0003: Protecting and removing snapshots](decisions/0003-protection-and-removal.md): protection by ZFS hold; removal by hand with a dry-run confirmation. Amended by 0005, superseded in part by 0006.
- [0004: Scope, versions and failures](decisions/0004-scope-versions-and-failures.md): no rollback or clone; OpenZFS 2.1 and later, text output; failures warn on the run. Amended by 0005, superseded in part by 0006.
- [0005: Snapshots per dataset](decisions/0005-snapshots-per-dataset.md): the snapshot target is the dataset holding a job's destination and those below it; retention per dataset with years and inheritance; whole-disk or dataset scope; Other snapshots actionable after a confirmation. Amended by 0007, superseded in part by 0006.
- [0006: Snapshots on a pool](decisions/0006-snapshots-on-a-pool.md): snapshots, retention and scopes belong to a pool, not a disk; the whole-disk scope is the whole-pool scope.
- [0007: Automatic snapshots per job](decisions/0007-automatic-snapshots-per-job.md): a job can turn its automatic snapshots off; snapshots already taken stay, unpruned.

## Open questions

Each question names the decision Task expected to settle it, or says it is deferred.

1. Deferred: scheduled snapshots independent of runs, and automatic snapshots of datasets outside every job's target (later Task; a new snapshot target source, see [0005](decisions/0005-snapshots-per-dataset.md)).
2. Deferred: rollback and clone (later Task, see [0004](decisions/0004-scope-versions-and-failures.md)).

What the app shows per snapshot, and how it shows `used`, is decided in the [v1 screen map](../design/screens.md#disk--snapshots).
