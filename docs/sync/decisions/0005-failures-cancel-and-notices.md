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
- How rsync's end sets the run's status (`apps/server/src/modules/sync/runs/exit-codes.ts`):

  | rsync ended                             | Status    | Error or warning                                    |
  | --------------------------------------- | --------- | --------------------------------------------------- |
  | exit 0                                  | succeeded | —                                                   |
  | exit 24 (files vanished from the share) | succeeded | warning `files-vanished`                            |
  | exit 23 (partial transfer)              | failed    | `partial-transfer`: a partial copy gets no snapshot |
  | cancelled, and the server asked for it  | cancelled | —                                                   |
  | cancelled, and the server didn't ask    | failed    | `interrupted`                                       |
  | any other exit code                     | failed    | `rsync-failed`, with what the code means            |
  | the helper refused with `source-empty`  | failed    | `source-empty`                                      |

- A run that was running when the helper or the host restarted is marked `failed` ("interrupted") by the server ([platform 0013](../../platform/decisions/0013-helper-protocol.md)). After a server restart, a running run whose handle the helper still lists is attached again and carries on. A run is `interrupted` when it has no handle, the helper no longer knows its handle, its dropped helper stream can't be attached again within 30 seconds, or the helper reports it cancelled when the server didn't ask.
- Cancel while the disk wakes or the share mounts stops the run at the next step. While it copies, rsync is cancelled and the share unmounted. During after-run hooks, Cancel aborts their signal and the run still ends succeeded, with the hook's warning. A hook that throws sets the warning `after-run-failed`; hooks that a Cancel or shutdown kept from starting set `after-run-skipped`. Once the run is finishing, Cancel is refused (`finishing`); once it ended, it is refused (`not-cancellable`).
- A notice is a run that ended failed or skipped, or succeeded with a warning, and that the user hasn't marked seen. These show on the dashboard and in the disk and job lists until the user marks them seen. Every run end is one internal event, so a channel such as email or a webhook can be added later without changing jobs or runs.
- A notice is not a record of its own: it is the run's own "seen" state. The frame counts notices through providers that feature modules register with the server's notice registry.
- `GET /api/runs?filter=notices` lists the unseen notices, newest first, with `counts.notices`. It uses the same rule as the `sync-runs` notice provider (one shared condition in `packages/core/src/sync.ts`), so the list and the count never disagree. The Overview reads it; Run history keeps its own filters.

## Consequences

- A broken share or disk is visible only when someone opens the app; external notices are a later Task.
- Cancelling leaves a partial copy; the next run continues it because of `--partial`.
