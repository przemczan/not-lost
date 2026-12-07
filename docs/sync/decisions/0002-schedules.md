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

### Details

- **Stored shape.** `sync_jobs.schedule` holds JSON, or null for None, checked against `scheduleSchema` on write and on read:
  - `{ "kind": "daily", "time": "HH:MM" }`
  - `{ "kind": "weekly", "weekdays": [1, 4], "time": "HH:MM" }`: ISO weekdays (1 is Monday, 7 is Sunday), at least one, no repeats, stored sorted
  - `{ "kind": "monthly", "day": 15, "time": "HH:MM" }`: day 1 to 28

  Times have minute precision on a 24-hour clock.

- **Time zone.** The server reads the host's IANA zone once at start (`Intl`), and a change to it applies at the next start. `GET /api/session` gives it to the web app, which shows every time in it. Local times are turned into UTC instants through `Intl` offset lookups, with no time zone library.
- **DST.** A time that doesn't exist on a spring-forward day runs shifted by the gap (02:30 becomes 03:30 when 02:00 jumps to 03:00). A time that occurs twice on a fall-back day runs once, at its first occurrence.
- **Baseline.** `sync_jobs.schedule_set_at` is set when a job is created, when its schedule changes, and when a disabled job is enabled. Scheduled times at or before it are never caught up, so enabling a job doesn't run the times missed while it was disabled.
- **Handled times.** A scheduled run records its time in `sync_runs.scheduled_for`, whether it ran or was skipped. The scheduler handles only times after the later of the baseline and the job's latest `scheduled_for`, so a restart never runs or skips a time twice. A unique index on `(job_id, scheduled_for)` is the backstop: a conflict on it is logged and ignored.
- **Catch-up.** One check both catches up at start and fires due times. Several times missed in one gap fold into the latest one, so a job gets at most one row per check: a run when it is under 12 hours late, else a `skipped` `missed` run. Exactly 12 hours late counts as too late. A time due while the job is queued or running is a `skipped` `already-running` run carrying its `scheduled_for`. Scheduled runs are never dry runs and don't keep the disk awake.
- **Timer.** The scheduler sleeps until the earliest next time, but never more than 60 seconds, so wall-clock jumps and NTP corrections are caught. Creating, editing or deleting a job wakes it. It starts only in the web server, after the sync engine is ready, and stops when the server closes.
- **Cron forms that fit the picker** (for [0007](0007-nas-sync-import.md)): `M H * * *` (daily), `M H * * <weekdays>` with a list or range of weekdays (weekly), and `M H D * *` with D from 1 to 28 (monthly), for a single minute M and hour H. Any other line doesn't fit and goes in the import report.

## Consequences

- Different jobs can run on different days, which a per-disk schedule could not do.
- No crontab and no import of cron syntax at run time. [0007](0007-nas-sync-import.md) converts old lines once.
- A cron-like advanced option can be added later without changing stored schedules for the picker.
