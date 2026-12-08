# 0006: Snapshots on a pool

Snapshots, retention and their lists belong to a Pool and its Datasets and Zvols, not to a Disk. The retention policy that was the disk's is the Pool's, and the whole-disk scope becomes the whole-pool scope. Existing policies move to their disk's Pool with nothing changed for the user. Decided for the Manage disk Initiative on 8 December 2026.

This supersedes in part [0001](0001-engine-creation-and-naming.md), [0002](0002-retention-and-pruning.md), [0003](0003-protection-and-removal.md), [0004](0004-scope-versions-and-failures.md) and [0005](0005-snapshots-per-dataset.md), wherever they say "disk" for what holds snapshots, a policy, a queue or a scope. It follows [devices 0006](../../devices/decisions/0006-disks-pools-and-partitions.md) and [devices 0007](../../devices/decisions/0007-waking-leases-and-degraded-pools.md).

## Context

Snapshots have always been ZFS's, per dataset of a pool ([0005](0005-snapshots-per-dataset.md)), but the decisions say "the disk's policy", "Disk › Snapshots", "the whole disk" and "the per-disk queue" because a disk had one pool. With several Pools per Disk and a Pool on two Disks, a Disk no longer names one set of datasets.

## Options weighed

- Where the retention policy lives: on the Pool; on the Disk, shared by its Pools.
- Scope name: "Whole pool"; keep "Whole disk".

## Decision

- **Target**: snapshots are taken, listed, protected and removed on a Pool's Datasets and Zvols. A job's snapshot target is worked out in its Pool, as [0005](0005-snapshots-per-dataset.md) says.
- **Retention**: the policy [0005](0005-snapshots-per-dataset.md) calls the disk's is the **Pool's policy**, with the same defaults, 7, 4, 6 and 0. A Dataset's effective policy is its own, else its nearest parent's, else the Pool's. A Pool's policy is its own, because each Pool holds different data; sharing one per Disk would tie unrelated Pools together and leave a Mirror with two.
- **Scope**: the list and the browser have the scope **Whole pool** or one Dataset (or Zvol, for the list). "Whole pool" replaces "Whole disk", since a Disk may now hold several pools; it behaves as the whole-disk scope did.
- **Queue and leases**: the Snapshots module's queue, `requireAwake` and `leases.touchHand` take a Pool ([devices 0007](../../devices/decisions/0007-waking-leases-and-degraded-pools.md)). A manual snapshot needs the Pool imported, not just its Disk awake. Two runs of one Pool still can't finish in the same second, so names don't clash.
- **Degraded**: snapshots on a degraded Mirror Pool are taken and pruned as usual.
- **Shapes**: the routes under `/api/disks/:diskId/` for snapshots, retention and datasets move to `/api/pools/:poolId/`, with the same bodies; `DatasetSummary.retention.source` `"disk"` becomes `"pool"`, and its `type` `"volume"` becomes `"zvol"`. The helper's known-target check knows a dataset by its Pool's GUID.
- **Migration**: each disk's four retention counts become its Pool's, and each `dataset_retention` row moves to that Pool ([devices 0006](../../devices/decisions/0006-disks-pools-and-partitions.md)). Snapshots live on the Pool itself, so none moves.

## Consequences

- Two Pools on one Disk keep their own snapshots and policies.
- The words "Whole disk" in Snapshots and Files change to "Whole pool" when the screens move to this model; nothing else the user sees changes for a Disk with one Pool.
