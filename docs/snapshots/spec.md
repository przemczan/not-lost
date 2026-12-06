# Snapshots spec

What NotLost v1 does with ZFS snapshots on the USB disks. Read it for the agreed scope and behaviour; open points are in the [README](README.md).

## v1 scope

- List a disk's snapshots, NotLost's and others', with their protection ([0003](decisions/0003-protection-and-removal.md), [0004](decisions/0004-scope-versions-and-failures.md)).
- Take a snapshot automatically after each successful run, and by hand with an optional label ([0001](decisions/0001-engine-creation-and-naming.md)).
- Keep automatic snapshots by per-disk counts of days, weeks and months, pruned by the app ([0002](decisions/0002-retention-and-pruning.md)).
- Protect and unprotect a snapshot, and remove unprotected ones, several at once ([0003](decisions/0003-protection-and-removal.md)).

## Behaviour

- **Engine**: the app runs `zfs` through the root helper. sanoid is not used.
- **Names**: `notlost-auto-<UTC time>` and `notlost-manual-<UTC time>`, taken recursively on the disk's pool. The app touches only `notlost-` snapshots.
- **When**: after a successful run, not after a dry run, a failed or a cancelled one. Manual snapshots need the disk awake.
- **Retention**: defaults 7 days, 4 weeks, 6 months; the newest automatic snapshot of each period is kept. Manual, held and foreign snapshots are never pruned; one being viewed waits for the next prune. Lowering a count shows what would go and asks first.
- **Protection**: a ZFS hold tagged `notlost`; a held snapshot is not pruned and not removable.
- **Removal**: dry-run list and space freed in the confirmation, audit-logged, never `-R`; a snapshot with a clone, or one being viewed, is refused.
- **Versions**: OpenZFS 2.1 or later, `zfs list -Hp` text only.
- **Failures**: shown per snapshot with ZFS's message; a failed automatic snapshot or prune marks the run with a warning and does not fail it.
- **Not in v1**: rollback, clone, scheduled snapshots.

## Terms

- **Snapshot**: a ZFS snapshot of a disk's pool, recursive over its datasets.
- **Automatic / manual snapshot**: taken by the app after a run, or on request.
- **Retention**: how many days, weeks and months of automatic snapshots are kept.
- **Protected**: holding a ZFS hold tagged `notlost`.
