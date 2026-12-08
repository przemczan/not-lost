# 0004: Scope, versions and failures

Rollback and clone are not in v1. The app supports OpenZFS 2.1 and later and reads `zfs list -Hp` text only. Snapshot and prune failures show per snapshot and mark the run with a warning.

> Amended by [0005](0005-snapshots-per-dataset.md): the list has a whole-disk scope, grouped by name as below, and a scope per dataset.

> Superseded in part by [0006](0006-snapshots-on-a-pool.md): where this says "disk" for what holds snapshots, a retention policy, a queue or a scope, read **pool**; the disk's policy is the pool's, and the whole-disk scope is the whole-pool scope.

## Context

Rollback destroys newer snapshots and live changes, and a clone writes to the pool and blocks destroys ([zfs snapshots](../research/zfs-snapshots.md)). JSON output exists only from OpenZFS 2.3.0. sanoid exits 0 after failed destroys, so nas-sync could not see them ([sanoid](../research/sanoid.md)).

## Options weighed

- Rollback or clone: neither; clone only; rollback with confirmation.
- Output: text only from 2.1; JSON from 2.3 and text before; 2.3 or later only.
- Failures: warn on the run; fail the run; log only.

## Decision

- Neither rollback nor clone is in v1. Getting a file back is a download from a snapshot ([browse 0003](../../browse/decisions/0003-downloads-and-read-only.md)).
- The app supports OpenZFS 2.1 and later. It lists snapshots with `zfs list -Hp -t snapshot -r -o name,creation,used,referenced,userrefs,notlost:label -s creation <pool>`, parsed by tab. No JSON output is used. `notlost setup` and `doctor` report an older or missing ZFS.
- The list groups the datasets' snapshots by the name after `@`, one row per name. Used and Referenced are the sums over the datasets, Used as ZFS reports it with a hint that it changes as neighbours go. _Amended by [0005](0005-snapshots-per-dataset.md):_ this is the whole-disk scope, where Created is the earliest creation and the label the shallowest dataset's; a dataset scope lists that dataset's own snapshots.
- Every `zfs` error of a create, destroy, hold or release is shown for its snapshot with ZFS's own message. A pool exported between the awake check and the call answers as asleep (409), not as a `zfs` failure.
- A failed automatic snapshot or prune does not fail the sync run: the run is successful and carries a warning, shown until seen like other notices ([sync 0005](../../sync/decisions/0005-failures-cancel-and-notices.md)). Its codes: `snapshot-failed` (no prune follows), `snapshot-cancelled` and `prune-cancelled` (the run was cancelled before that step), and `prune-failed`.

## Consequences

- One parser is tested and works on Debian 12 and Ubuntu 22.04.
- A user who wants rollback or clone uses `zfs` on the host.
- What the list shows per snapshot, and whether `used` is shown as is, is for the prototype.
