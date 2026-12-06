# Sync

Sync jobs (SMB share to USB disk), runs, schedules and history. Read it for the domain's decisions and open questions.

## Links

- [Spec](spec.md)
- [Glossary](glossary.md)
- [Research: nas-sync](research/nas-sync.md)

## Decisions

- [0001: Sync job and terms](decisions/0001-sync-job-and-terms.md)
- [0002: Schedules](decisions/0002-schedules.md)
- [0003: Runs, queue and overlap](decisions/0003-runs-queue-and-overlap.md)
- [0004: rsync options and deletion](decisions/0004-rsync-options-and-deletion.md)
- [0005: Failures, cancel and notices](decisions/0005-failures-cancel-and-notices.md)
- [0006: Run history and logs](decisions/0006-run-history-and-logs.md)
- [0007: Moving nas-sync config over](decisions/0007-nas-sync-import.md)

## Open questions

Each question names the decision Task expected to settle it, or says it is deferred.

1. Is a snapshot taken after a run, and is it part of the job? (Grilling: snapshot management and browsing behaviour)
2. How does the app show live progress and failures of a run? (Prototype: screen design)
3. Deferred: failure notices by email or webhook (later Task, see [0005](decisions/0005-failures-cancel-and-notices.md)).
4. Deferred: a bandwidth limit per job (see [0004](decisions/0004-rsync-options-and-deletion.md)).
5. Deferred: what happens to a job's run history when the job is deleted (see [0006](decisions/0006-run-history-and-logs.md)).

How decrypted SMB credentials reach `mount.cifs` is decided in [platform 0003](../platform/decisions/0003-runtime-and-root-access.md).
