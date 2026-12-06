# Sync spec

What NotLost v1 does with sync jobs. Read it for the agreed scope and terms; open points are in the [README](README.md).

## v1 scope

- Set up a sync job that copies an SMB share to a USB disk.
- Run a job on demand, including a dry run.
- Schedule a job.
- See each run's history and logs.
- Waking and sleeping the disk and importing and exporting its pool happen around a run.

## Terms

- **Sync job**: a saved setup that copies files from an SMB share to a device.
- **Run**: one execution of a job, started on demand or by its schedule.
- **Dry run**: a run that shows what would change and changes nothing.
- **Schedule**: when a job runs by itself.
- **History**: the list of past runs with their logs.
