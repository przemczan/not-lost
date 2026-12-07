# 0004: Operation queue and leases

The server keeps one operation queue per disk for wake, import, export and sleep. Runs and browse sessions hold leases; a disk sleeps only with no lease. The helper also refuses a second mutating operation on the same disk.

## Context

`nas-sync` has no locking between wake, sleep and runs ([research](../research/nas-sync.md)). Runs are queued per disk ([sync 0003](../../sync/decisions/0003-runs-queue-and-overlap.md)), and a user may browse a disk while it works.

## Options weighed

- Per-disk operation queue with leases and a helper check; a lock on runs only; one global lock.

## Decision

- Wake, import, export and sleep of a disk run one at a time through its queue in the server.
- A run holds a lease while it is queued or running. A browse session holds a lease that ends 10 minutes after its last request. Waking a disk by hand takes a "Woken by hand" lease that ends 10 minutes after the last action on the disk.
- A disk exports and sleeps only when no lease is held. A manual sleep is refused while a run is active; while someone browses, the UI asks to end browsing first.
- The helper refuses a second mutating operation on the same disk, as a second line of defence.
- Different disks do not block each other.

## Consequences

- A server bug cannot export a pool during a helper operation, because the helper refuses it.
- Where leases are kept, and how the queue and leases are rebuilt after a server restart, is not decided here (see the [README](../README.md)).
