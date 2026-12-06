# Sync glossary

The words the UI uses for sync, and the code uses the same ones. Other docs that still say "device" mean a **disk**.

- **Disk**: a USB backup disk the app manages, with one ZFS pool. Code: `Disk`, `diskId`.
- **Sync job** (job): one SMB share, with an optional subfolder, copied to one folder on one disk's pool. It has its own options and schedule. See [0001](decisions/0001-sync-job-and-terms.md).
- **Share**: the SMB source of a job, with its credentials.
- **Run**: one execution of a job, started on demand or by its schedule. Its status is queued, running, succeeded, failed, cancelled or skipped.
- **Dry run**: a run started by hand that shows what would change and changes nothing.
- **Schedule**: when a job runs by itself: daily, weekly on chosen days, or monthly, at a time. See [0002](decisions/0002-schedules.md).
- **Queue**: the runs waiting for one disk. The disk wakes once for the queue and sleeps when it is empty.
- **Wake / Sleep**: power the disk up and import its pool, or export the pool and power it down.
- **History**: the list of past runs with their summaries and logs. See [0006](decisions/0006-run-history-and-logs.md).
- **Mirror**: a job option that deletes files on the disk that are gone from the share.
