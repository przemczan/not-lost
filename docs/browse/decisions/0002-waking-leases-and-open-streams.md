# 0002: Waking, leases and open streams

Browsing does not wake a disk: the user wakes it with a button. A browse session holds a lease until 10 minutes after its last request. When the session ends, new reads are refused and open streams are aborted. A snapshot being viewed cannot be removed.

> Superseded in part by [devices 0007](../../devices/decisions/0007-waking-leases-and-degraded-pools.md): browsing works on a pool; the browse session and its lease are per pool, and Wake wakes that pool.

## Context

A wake takes up to 90 s and spins up a disk ([devices 0002](../../devices/decisions/0002-wake-readiness-and-sleep.md)). Leases and the sleep rule are in [devices 0004](../../devices/decisions/0004-operation-queue-and-leases.md). An open file blocks pool export and snapshot destroy ([research](../research/reading-files.md)).

## Options weighed

- Sleeping disk: show Wake and wait for the click; wake on open; browse only while awake.
- Open streams at export or removal: abort them; let them finish; let the export fail as busy.

## Decision

- Opening the browser on a disk that is asleep does not wake it. The page says it is asleep and offers Wake; the wake and import follow the devices rules. A browse request on a disk that is not awake and imported is refused with that reason.
- The first browse request after the wake starts a browse session with a lease. Each request extends it to 10 minutes after that request. The disk then sleeps as its "sleep when the queue is empty" setting says ([devices 0002](../../devices/decisions/0002-wake-readiness-and-sleep.md)).
- A browse session ends when the user ends it, when it times out, or when the user confirms ending it to let a manual sleep or export go ahead ([devices 0004](../../devices/decisions/0004-operation-queue-and-leases.md)). Then new reads are refused at once and open streams are aborted.
- Removing or pruning a snapshot that is being viewed is refused until its session ends, and the UI says so ([snapshots 0003](../../snapshots/decisions/0003-protection-and-removal.md)).
- A disk has at most one browse session, shared by every tab and user, on one `browse` lease. A request on a disk that is asleep, waking or locked is refused with `asleep`, `waking` or `locked` and opens nothing.
- While a download is open, the session touches the lease every 60 s, so a download longer than 10 minutes isn't cut off.
- A snapshot counts as being viewed once it was listed or downloaded from in the open session, until that session ends. The check is best effort.
- A listing has 60 s in all, and a download is aborted after 60 s without a byte going to the client; both answer `timed-out`.
- When a session ends, whatever the reason, it is closed at once (a request still in it answers `session-ended`), its open downloads are aborted so the helper closes their files before a sleep or export goes on, and its listing cache and viewed snapshots are dropped. The next request opens a new session only if the disk is still awake. End browsing ends the lease like a sleep's confirmation does, so the disk then sleeps as its setting says.
- A sync run goes ahead while a disk is browsed ([sync 0003](../../sync/decisions/0003-runs-queue-and-overlap.md)). Every read has a timeout, so a stuck disk does not hold a request forever.

## Consequences

- No browse request spins up a disk by accident.
- A download cut off by the end of a session can be repeated, because range requests are supported ([0003](0003-downloads-and-read-only.md)).
- The disk stays awake for up to 10 minutes after the last click.
