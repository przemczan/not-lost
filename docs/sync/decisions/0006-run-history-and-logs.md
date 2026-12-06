# 0006: Run history and logs

Every run's summary is kept forever. Full log lines are kept 90 days, at most 20,000 lines per run.

## Context

`nas-sync` has no history, only a log file per disk without rotation (see [research](../research/nas-sync.md)). [Platform 0010](../../platform/decisions/0010-persistence.md) stores history and run logs as SQLite rows and leaves the cap and retention here. [Platform 0011](../../platform/decisions/0011-live-run-progress.md) streams progress from the stored log.

## Options weighed

- Summaries forever and logs with a cap and age limit; everything forever; the last 50 runs per job.

## Decision

- A run summary has: job, disk, trigger (schedule, manual, dry run), status, queued, start and end times, files and bytes copied, files deleted, and the error. Summaries are never removed.
- Log lines are kept 90 days. Each run keeps at most 20,000 lines: error lines are always kept, and when the cap is hit the middle of the file listing is trimmed.
- The numbers are fixed defaults in one place in the code, not user settings in v1.
- What happens to a job's history when the job is deleted is not decided here (see the [README](../README.md)).

## Consequences

- The database grows by summaries only, over time; logs are bounded.
- Logs older than 90 days are removed by the server.
- A very long file listing loses its middle; the start, the end and all errors remain.
