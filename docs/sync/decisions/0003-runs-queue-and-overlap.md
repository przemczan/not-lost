# 0003: Runs, queue and overlap

Each disk has a queue and runs one job at a time; different disks run in parallel. A job already running or queued is skipped. Browsing never blocks a run.

> Superseded in part by [0008](0008-jobs-on-a-pool.md): runs are queued per pool, one at a time; runs of different pools, on one disk too, may run at the same time.

## Context

`nas-sync` shares one mount path and has no locking, so two runs would clash (see [research](../research/nas-sync.md)). A user may browse a disk while a run is due. How wake, sleep, leases and the helper keep operations apart is in [devices 0004](../../devices/decisions/0004-operation-queue-and-leases.md).

## Options weighed

- Same job due while running: skip; queue another; run in parallel.
- Different jobs: one at a time per disk; one at a time overall; all in parallel.
- Browsing during a run: run goes ahead; run waits; ask each time.

## Decision

- A job that is running or queued is not started again. A scheduled start is recorded as a `skipped` run with the reason "already running"; a manual start is refused with a message.
- Runs of one disk go through its queue, one at a time, in the order they were queued. The disk wakes when the queue gets its first run and sleeps when it is empty, if the disk's "sleep when the queue is empty" setting is on ([devices 0002](../../devices/decisions/0002-wake-readiness-and-sleep.md)).
- A job cannot be deleted while one of its runs is queued or running; it can be again once the run ends or is cancelled. Edits to a job apply from its next run.
- Runs on different disks may run at the same time. Each run mounts its share on its own mount point under the NotLost mount root.
- A run goes ahead while the disk is browsed, because browsing is read-only. The disk is not put to sleep while a browse lease is held.
- A dry run counts as a run for overlap: while a job has a dry run queued or running, it is not started again.
- A disabled job is left out of schedules but can still be run by hand.
- The queue is the run rows themselves: a queued run is a `sync_runs` row with status `queued`, worked through in `queued_at` order by one worker per disk. The rows survive a restart; after `disks.ready` each queued run takes its run lease again, before the restart lease can end, and the workers start again.
- A run copies its job's settings (share, subfolder, destination, mirror, excludes) when it leaves the queue, so an edit made while it waits applies to it, and an edit made while it runs doesn't.
- After-run hooks, such as taking a snapshot, run inside the run's lease, before it is released, so the disk can't sleep or be exported between the copy and the snapshot.

## Consequences

- One failed or slow job delays only its own disk's queue.
- Browsers can see files change during a run.
- A run stays queued until the disk is ready; if waking fails, its queued runs fail with the reason.
