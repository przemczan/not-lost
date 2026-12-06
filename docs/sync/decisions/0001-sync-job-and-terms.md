# 0001: Sync job and terms

A sync job copies one SMB share (with an optional subfolder) to one folder on one disk's pool. The UI and the code call a USB disk a "disk".

## Context

`nas-sync` has a task `{id, device_id, source, destination, username, password, enabled}` and calls the USB disk a "device" (see [research](../research/nas-sync.md)). The UI is the source of terms for the code.

## Options weighed

- Job shape: one share-to-folder pair; a job with several pairs.
- Term for the USB disk: disk; device; backup disk.

## Decision

- A job is one share-to-folder pair on one disk. Several pairs mean several jobs.
- A job has a name, a share (address, optional subfolder, credentials), a disk and a destination folder in the disk's pool, an enabled flag, a schedule ([0002](0002-schedules.md)) and its rsync options ([0004](0004-rsync-options-and-deletion.md)).
- The UI and the code say **disk** (`Disk`, `diskId`). The terms are in the [glossary](../glossary.md).

## Consequences

- Each job is shown, run, failed and retried on its own; grouping happens per disk by its queue ([0003](0003-runs-queue-and-overlap.md)).
- The `devices` domain keeps its folder name, but the docs and code use "disk".
