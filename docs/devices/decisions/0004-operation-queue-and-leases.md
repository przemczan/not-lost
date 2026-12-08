# 0004: Operation queue and leases

The server keeps one operation queue per disk for wake, import, export and sleep. Runs and browse sessions hold leases; a disk sleeps only with no lease. The helper also refuses a second mutating operation on the same disk.

> Superseded in part by [0007](0007-waking-leases-and-degraded-pools.md): leases and the operation queue for import and export are per pool, and a pool's lease holds each of its disks awake; each disk keeps a queue for bind, spin-down, unbind and health; a new `upkeep` lease is held while a pool resilvers.

## Context

`nas-sync` has no locking between wake, sleep and runs ([research](../research/nas-sync.md)). Runs are queued per disk ([sync 0003](../../sync/decisions/0003-runs-queue-and-overlap.md)), and a user may browse a disk while it works.

## Options weighed

- Per-disk operation queue with leases and a helper check; a lock on runs only; one global lock.

## Decision

- Wake, import, export and sleep of a disk run one at a time through its queue in the server.
- A lease has a kind: `run`, `browse`, `hand` or `restart`.
- A `run` lease is held while the run is queued or running and has no expiry. A run may ask to keep the disk awake (`keepAwake`, see [0002](0002-wake-readiness-and-sleep.md)).
- A `browse` lease ends 10 minutes after the session's last request.
- A `hand` lease ("Woken by hand") is taken by Wake disk and Import anyway, or extended if held. It ends 10 minutes after the last action on the disk: those two, or a run's or browse's `ensureAwake` while the lease is held (it never takes one). Every manual snapshot action (list excepted: take, preview removal, remove, protect, unprotect) and the retention preview count as an action too: they call `leases.touchHand(diskId)`, which extends a held `hand` lease to 10 minutes from now and never takes one ([snapshots 0003](../../snapshots/decisions/0003-protection-and-removal.md)). They take no lease of their own: `requireAwake`, the Snapshots module's per-disk queue and the helper's pool lock are enough.
- A `restart` lease is described below. `browse`, `hand` and `restart` all use the same 10 minutes.
- A disk exports and sleeps only when no lease is held. A manual sleep is refused while a run is active; while someone browses, the UI asks to end browsing first. A manual sleep ends the browse, hand and restart leases.
- The queue and leases are kept in memory. The host and the stored runs are the source of truth, so nothing else is stored.
- After a restart they are rebuilt:
  - The first presence pass ([0001](0001-adding-and-recognising-disks.md)) gives every disk found imported a 10-minute `restart` lease, as nobody is known to hold it.
  - Sync re-acquires `run` leases for its stored queued and running runs at startup, after `services.disks.ready` and before the restart lease can end, so a disk with queued runs never sleeps in between.
  - An operation the helper still runs from before the restart answers `Busy`; the server's 30 s retry of `Busy` covers it.
  - Browse sessions are lost ([browse 0002](../../browse/decisions/0002-waking-leases-and-open-streams.md)).
- The helper refuses a second mutating operation on the same disk, as a second line of defence.
- Different disks do not block each other.

## Consequences

- A server bug cannot export a pool during a helper operation, because the helper refuses it.
- A restart does not put an awake disk to sleep at once, and does not lose queued runs; it costs up to 10 minutes of extra awake time for a disk nobody uses.
