# 0002: Schedules

A schedule belongs to a job and is set with a simple picker. The in-app scheduler runs due jobs; a run missed by less than 12 hours is caught up, an older one is skipped.

## Context

`nas-sync` has one crontab line per disk, validated only as five fields, and the crontab is the only record. [Platform 0012](../../platform/decisions/0012-scheduling.md) puts the scheduler in the server and stores schedules in the database, and leaves catch-up to this Task.

## Options weighed

- Schedule per job; per disk; both.
- Raw cron expression; a picker; a picker plus an advanced cron option.
- Catch-up: run once if the miss is under 12 hours; always run once; never.

## Decision

- Each job has at most one schedule: daily, weekly on chosen weekdays, or monthly on a day from 1 to 28 (so every month has it), at a time of day. It is stored as structured data and the UI has no cron syntax. The time zone is the host's.
- Due jobs go into their disk's queue ([0003](0003-runs-queue-and-overlap.md)), so jobs due together share one wake and sleep cycle.
- A run missed because the server was down is started once on the next start when it is less than 12 hours late. An older one is not run and a `skipped` run is written to history. A run missed because the same job was still running is skipped the same way.
- A disabled job is not scheduled.

## Consequences

- Different jobs can run on different days, which a per-disk schedule could not do.
- No crontab and no import of cron syntax at run time. [0007](0007-nas-sync-import.md) converts old lines once.
- A cron-like advanced option can be added later without changing stored schedules for the picker.
