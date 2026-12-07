# 0005: Failures, cancel and notices

One failed job does not stop the others, and nothing is retried automatically. Queued and running runs can be cancelled. Failures are shown in the app only in v1.

## Context

In `nas-sync` a failed task does not stop the others and failure is returned at the end, with no notification and no cancel (see [research](../research/nas-sync.md)). The helper owns rsync and can cancel it by handle ([platform 0013](../../platform/decisions/0013-helper-protocol.md)).

## Options weighed

- Failure among several: continue; retry once after 10 minutes; stop the queue.
- Cancel: queued and running; queued only; none.
- Notices: in-app only; plus email; plus webhook.

## Decision

- A failed run has status `failed` and an error. The other runs in the queue still run, and the disk still sleeps when the queue is empty. No automatic retry; the next schedule or a "run again" button starts it.
- A queued run can be cancelled and is removed from the queue. A running run is cancelled by stopping rsync and unmounting the share; its status is `cancelled` and the files already copied stay.
- A run that was running when the helper or the host restarted is marked `failed` ("interrupted") by the server ([platform 0013](../../platform/decisions/0013-helper-protocol.md)).
- Failed and skipped runs show on the dashboard and in the disk and job lists until the user marks them seen. Every run end is one internal event, so a channel such as email or a webhook can be added later without changing jobs or runs.
- A notice is not a record of its own: it is the run's own "seen" state. The frame counts notices through providers that feature modules register with the server's notice registry.

## Consequences

- A broken share or disk is visible only when someone opens the app; external notices are a later Task.
- Cancelling leaves a partial copy; the next run continues it because of `--partial`.
