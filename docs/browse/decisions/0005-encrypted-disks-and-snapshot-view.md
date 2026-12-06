# 0005: Encrypted disks and the snapshot view

Disks with encrypted datasets are not supported in v1 and show as locked. The snapshot view shows one same-named recursive snapshot across all datasets of the pool.

## Context

Encrypted datasets need a key to mount ([research](../research/reading-files.md)). The app takes snapshots recursively on the pool ([snapshots 0001](../../snapshots/decisions/0001-engine-creation-and-naming.md)), so a snapshot name exists on every dataset.

## Options weighed

- Encryption: not supported; load a key at wake.
- Snapshot view: the same-named snapshot across datasets; one dataset at a time.

## Decision

- A disk with any encrypted dataset shows "locked, not browsable". The app loads no keys.
- A snapshot view is chosen by snapshot name. It shows the pool's dataset tree as it was in that snapshot, reading each dataset's `.zfs/snapshot/<name>`. A dataset that has no snapshot of that name shows as empty with a notice.
- Only datasets that are mounted are browsable; an unmounted dataset is not shown.

## Consequences

- Encrypted disks are a later Task if needed.
- ZFS mounts each dataset's snapshot under `.zfs/snapshot` on first access, so the first read of a snapshot is slower.
