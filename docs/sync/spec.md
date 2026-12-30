# Sync spec

What NotLost v1 does with sync jobs. Read it for the agreed scope and behaviour; the words are in the [glossary](glossary.md), open points in the [README](README.md).

## v1 scope

- Set up a sync job: one SMB share (and optional subfolder) copied to one folder in a pool ([0001](decisions/0001-sync-job-and-terms.md), [0008](decisions/0008-jobs-on-a-pool.md)).
- Run a job on demand, including a dry run, and cancel a queued or running run ([0004](decisions/0004-rsync-options-and-deletion.md), [0005](decisions/0005-failures-cancel-and-notices.md)).
- Schedule a job: daily, weekly or monthly at a time ([0002](decisions/0002-schedules.md)).
- See each run's history and logs ([0006](decisions/0006-run-history-and-logs.md)).
- Waking and importing a pool, and exporting it and sleeping its disks, happen around the pool's queue of runs ([devices spec](../devices/spec.md)).
- Move `nas-sync` config over once ([0007](decisions/0007-nas-sync-import.md)).

## Behaviour

- **Queue**: each pool runs one job at a time in the order queued; different pools, on one disk too, run at the same time ([0008](decisions/0008-jobs-on-a-pool.md)). A job that is running or queued is not started again: a scheduled start is recorded as skipped, a manual one is refused ([0003](decisions/0003-runs-queue-and-overlap.md)).
- **Renamed or destroyed datasets**: a job is never rewritten. Renaming or destroying a dataset warns about each job whose folder is under it; the job keeps its folder, so its next run copies into a new folder at the old path ([devices 0008](../devices/decisions/0008-datasets-create-rename-destroy.md)). A dataset's mountpoint or read-only change never rewrites a job either: it keeps its folder, and read-only makes its runs fail ([devices 0009](../devices/decisions/0009-dataset-properties.md)).
- **Browsing**: a run goes ahead while the pool is browsed.
- **Snapshot**: after a successful run the app takes a snapshot of the dataset holding the destination and those below it ([snapshots 0005](../snapshots/decisions/0005-snapshots-per-dataset.md)); a failed snapshot warns on the run without failing it. A job with **Automatic snapshots** off takes none and prunes nothing ([snapshots 0007](../snapshots/decisions/0007-automatic-snapshots-per-job.md)).
- **rsync**: fixed archive, stats and partial options. The only rsync options a job sets are mirror (delete files gone from the share; on by default) and exclude patterns. With mirror, the run fails if the share did not mount or is empty.
- **Catch-up**: a scheduled run missed by less than 12 hours starts when the server is back; an older one is recorded as skipped.
- **Failure**: one failed job does not stop the rest; there is no automatic retry. Failures and skips show in the app until seen; no email or webhook in v1.
- **Schedule view**: schedule times are worked out on the server in the host's time zone, so daylight saving changes never reach the browser. `GET /api/schedules/upcoming?diskId=&poolId=&limit=` gives each enabled job's next run, soonest first. `GET /api/schedules/timeline?from=&to=&diskId=&poolId=` gives, for a window of at most 8 days, every time each enabled, scheduled job is due inside it, with how long the job's last finished run took (succeeded or failed, not a dry run; null when there is none), and the runs that overlap the window, queued ones left out. A window that is empty, reversed or longer than 8 days is refused with a validation error. Both answer the host's time zone with the times. A `diskId` takes the jobs of each pool on that disk ([0008](decisions/0008-jobs-on-a-pool.md)).
- **History**: summaries are kept forever; logs 90 days, at most 20,000 lines per run.
- **Destroyed pool**: a pool with sync jobs or a queued or running run can't be destroyed. Its finished runs outlive it: their `pool_id` becomes null, they keep the pool's name and disk labels copied when queued, and History and the Run page show them without a link to the pool ([devices 0011](../devices/decisions/0011-destroying-a-pool.md)).
