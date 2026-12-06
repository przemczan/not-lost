# Sync

Sync jobs (SMB share to USB disk), runs, schedules and history. Read it for the domain's decisions and open questions.

## Links

- [Spec](spec.md)
- [Research: nas-sync](research/nas-sync.md)

## Decisions

None yet.

## Open questions

Each question names the decision Task expected to settle it, or "no Task".

1. What fields does a job have, and can one job have several share-to-folder pairs? (Grilling: sync jobs, schedules and run history)
2. Which rsync options are fixed and which can the user change? Is `--delete` always on? (Grilling: sync jobs, schedules and run history)
3. How are schedules stored and run, given the crontab was the only record in nas-sync? The scheduler's place is decided in [platform ADR 0012](../platform/decisions/0012-scheduling.md). (Grilling: sync jobs, schedules and run history)
4. How are runs of one device grouped into a single wake and sleep cycle? (Grilling: sync jobs, schedules and run history)
5. What does run history keep (status, times, stats, full log), and for how long? (Grilling: sync jobs, schedules and run history)
6. Can runs be cancelled, and how are two runs at once prevented? (Grilling: sync jobs, schedules and run history)
7. How are decrypted SMB credentials handed to `mount.cifs`? Storage is decided in [platform ADR 0002](../platform/decisions/0002-secrets-and-audit-log.md). (no Task)
8. Is a snapshot taken after a run, and is it part of the job? (Grilling: snapshot management and browsing behaviour)
9. How does the app show live progress and failures of a run? (Prototype: screen design)
10. What happens on failure of one job among several: continue, retry, notify? (no Task)
