# Sync

Sync jobs (SMB share to a pool on a USB disk), runs, schedules and history. Read it for the domain's decisions and open questions.

## Links

- [Spec](spec.md)
- [Glossary](glossary.md)
- [Research: nas-sync](research/nas-sync.md)

## Decisions

- [0001: Sync job and terms](decisions/0001-sync-job-and-terms.md). Superseded in part by 0008.
- [0002: Schedules](decisions/0002-schedules.md)
- [0003: Runs, queue and overlap](decisions/0003-runs-queue-and-overlap.md). Superseded in part by 0008.
- [0004: rsync options and deletion](decisions/0004-rsync-options-and-deletion.md)
- [0005: Failures, cancel and notices](decisions/0005-failures-cancel-and-notices.md)
- [0006: Run history and logs](decisions/0006-run-history-and-logs.md)
- [0007: Moving nas-sync config over](decisions/0007-nas-sync-import.md). Superseded in part by 0008.
- [0008: Jobs on a pool](decisions/0008-jobs-on-a-pool.md): a job copies to a folder in a pool, not on a disk; runs are queued per pool.

## Open questions

Each question names the decision Task expected to settle it, or says it is deferred.

1. Deferred: failure notices by email or webhook (later Task, see [0005](decisions/0005-failures-cancel-and-notices.md)).
2. Deferred: a bandwidth limit per job (see [0004](decisions/0004-rsync-options-and-deletion.md)).

How the app shows a run's live progress and failures is decided in the [v1 screen map](../design/screens.md#run).

How decrypted SMB credentials reach `mount.cifs` is decided in [platform 0003](../platform/decisions/0003-runtime-and-root-access.md).
