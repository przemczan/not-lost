# Sync spec

What NotLost v1 does with sync jobs. Read it for the agreed scope and behaviour; the words are in the [glossary](glossary.md), open points in the [README](README.md).

## v1 scope

- Set up a sync job: one SMB share (and optional subfolder) copied to one folder on a disk's pool ([0001](decisions/0001-sync-job-and-terms.md)).
- Run a job on demand, including a dry run, and cancel a queued or running run ([0004](decisions/0004-rsync-options-and-deletion.md), [0005](decisions/0005-failures-cancel-and-notices.md)).
- Schedule a job: daily, weekly or monthly at a time ([0002](decisions/0002-schedules.md)).
- See each run's history and logs ([0006](decisions/0006-run-history-and-logs.md)).
- Waking and sleeping the disk and importing and exporting its pool happen around the disk's queue of runs ([devices spec](../devices/spec.md)).
- Move `nas-sync` config over once ([0007](decisions/0007-nas-sync-import.md)).

## Behaviour

- **Queue**: each disk runs one job at a time in the order queued; different disks run at the same time. A job that is running or queued is not started again: a scheduled start is recorded as skipped, a manual one is refused ([0003](decisions/0003-runs-queue-and-overlap.md)).
- **Browsing**: a run goes ahead while the disk is browsed.
- **Snapshot**: after a successful run the app takes a snapshot of the disk's pool ([snapshots 0001](../snapshots/decisions/0001-engine-creation-and-naming.md)); a failed snapshot warns on the run without failing it.
- **rsync**: fixed archive, stats and partial options. A job sets only mirror (delete files gone from the share; on by default) and exclude patterns. With mirror, the run fails if the share did not mount or is empty.
- **Catch-up**: a scheduled run missed by less than 12 hours starts when the server is back; an older one is recorded as skipped.
- **Failure**: one failed job does not stop the rest; there is no automatic retry. Failures and skips show in the app until seen; no email or webhook in v1.
- **Schedule view**: schedule times are worked out on the server in the host's time zone, so daylight saving changes never reach the browser. `GET /api/schedules/upcoming?diskId=&limit=` gives each enabled job's next run, soonest first. `GET /api/schedules/timeline?from=&to=&diskId=` gives, for a window of at most 8 days, every time each enabled, scheduled job is due inside it, with how long the job's last finished run took (succeeded or failed, not a dry run; null when there is none), and the runs that overlap the window, queued ones left out. A window that is empty, reversed or longer than 8 days is refused with a validation error. Both answer the host's time zone with the times.
- **History**: summaries are kept forever; logs 90 days, at most 20,000 lines per run.
