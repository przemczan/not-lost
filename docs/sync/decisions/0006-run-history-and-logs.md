# 0006: Run history and logs

Every run's summary is kept forever. Full log lines are kept 90 days, at most 20,000 lines per run.

## Context

`nas-sync` has no history, only a log file per disk without rotation (see [research](../research/nas-sync.md)). [Platform 0010](../../platform/decisions/0010-persistence.md) stores history and run logs as SQLite rows and leaves the cap and retention here. [Platform 0011](../../platform/decisions/0011-live-run-progress.md) streams progress from the stored log.

## Options weighed

- Summaries forever and logs with a cap and age limit; everything forever; the last 50 runs per job.

## Decision

- A run summary has: job, disk, trigger (schedule, manual, dry run), status, queued, start and end times, files and bytes copied, files deleted, and the error. Summaries are never removed.
- Log lines are kept 90 days. Each run keeps at most 20,000 lines: error lines are always kept, and when the cap is hit the middle of the file listing is trimmed.
- How the cap trims: lines are kept in order up to 20,000. After that, each written batch deletes the oldest lines that aren't errors and come after the first 10,000 (the head), so the head and the newest lines stay. Only when nothing but error lines is left after the head are the oldest of those errors trimmed too, so the cap always holds. The run's `log_trimmed` counts the lines dropped, and the Run screen says so.
- Retention: at start and then once a day, the server deletes the log lines of runs that ended more than 90 days ago and sets the run's `log_removed_at`. The summary stays.
- The numbers are fixed defaults in one place in the code (`apps/server/src/modules/sync/runs/limits.ts`), not user settings in v1.
- Live progress lives on the run row (bytes, rate, files, deleted, current file). It is written at most once a second, in the same transaction as the log lines of that batch; lines are batched every 250 ms or 500 lines. Each batch is committed before anything is sent ([platform 0011](../../platform/decisions/0011-live-run-progress.md)), so the row and the stream never disagree.
- Log inserts are idempotent: a line's key is `(run_id, seq)` and a repeated insert is ignored (`ON CONFLICT DO NOTHING`). A copied line's seq is the run's `copy_seq_base` plus the helper's event seq, and the run stores the last helper seq it committed, so attaching again after a restart with an overlapping `afterSeq` neither loses nor duplicates a line.
- Two run streams, by the stream-kind rule of platform 0011:
  - `GET /api/runs/:runId/events` is a **progress** stream: `run.log` carries the line's seq as its id, and `run.progress` and `run.state` carry the run's current log seq. It replays from `Last-Event-ID` or `?after=`, then goes on live. For an ended run it sends `run.state` and `run.end`, then closes.
  - `GET /api/runs/events` is a **full-state** stream: on connect one `run.state` per active run, then each change (progress at most once a second) and `run.ended`, with no ids.
- Deleting a job keeps its runs in history, labelled with the deleted job's name.

## Consequences

- The database grows by summaries only, over time; logs are bounded.
- Logs older than 90 days are removed by the server.
- A very long file listing loses its middle; the start, the end and all errors remain.
