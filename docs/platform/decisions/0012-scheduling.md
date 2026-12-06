# 0012: Scheduling

The web server owns the scheduler. Schedules live in the database; a run missed while the server was down runs when it starts again.

## Context

The `nas-sync` crontab was the only record of schedules (see [research](../research/nas-sync.md)). [0003](0003-runtime-and-root-access.md) left open who triggers scheduled runs when the web service is down.

## Options weighed

- Scheduler in the web server, with catch-up on start.
- Scheduler in the root helper.
- systemd timers generated per schedule.
- Cron entries written by the app.

## Decision

- The scheduler runs inside `apps/server`. It starts runs through the helper socket like a manual run.
- The server is the only database writer, so schedules and results need no buffering or second writer.
- A run due while the server was down is started on the next start. How many missed runs are caught up, and when a late run is skipped, is set by the sync Task.

## Consequences

- If the web service is down at the scheduled time, the run is late, not lost.
- The helper stays small and has no schedule logic.
- A run started by the scheduler goes on if the server restarts, because the helper owns `rsync` ([0013](0013-helper-protocol.md)).
- The service should be enabled to start at boot, and `notlost doctor` can report a stopped service.
