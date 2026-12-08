# 0001: Sync job and terms

A sync job copies one SMB share (with an optional subfolder) to one folder on one disk's pool. The UI and the code call a USB disk a "disk".

> Superseded in part by [0008](0008-jobs-on-a-pool.md): a job copies to a folder in a pool, not on a disk, and destinations can't overlap on one pool; a disk may hold several pools.

## Context

`nas-sync` has a task `{id, device_id, source, destination, username, password, enabled}` and calls the USB disk a "device" (see [research](../research/nas-sync.md)). The UI is the source of terms for the code.

## Options weighed

- Job shape: one share-to-folder pair; a job with several pairs.
- Term for the USB disk: disk; device; backup disk.

## Decision

- A job is one share-to-folder pair on one disk. Several pairs mean several jobs.
- A job has a name, a share (address, optional subfolder, credentials), a disk and a destination folder in the disk's pool, an enabled flag, a schedule ([0002](0002-schedules.md)) and its rsync options ([0004](0004-rsync-options-and-deletion.md)).
- The UI and the code say **disk** (`Disk`, `diskId`). The terms are in the [glossary](../glossary.md).
- Field rules, checked by the server with the schemas in `packages/contracts/src/sync.ts`, which the form shows as they are:
  - **Name**: trimmed, 1 to 80 characters, unique without regard to case.
  - **Address**: `//host/share`, a host and one share name, with no backslash or control character.
  - **User name**: no `%` (`mount.cifs` reads it as a separator) and no control character.
  - **Password**: at most 1 KiB. It is encrypted by the helper's `secrets.encrypt` ([platform 0002](../../platform/decisions/0002-secrets-and-audit-log.md)), and is never returned or logged; the API says only whether one is set.
  - **Subfolder** and **destination**: relative paths by the helper's path rules ([helper-spec](../../platform/helper-spec.md)). An empty subfolder is the share root; the destination has at least one part.
  - **Exclude patterns**: at most 100, each at most 1 KiB, with no NUL or line break.
  - **Disk**: a disk NotLost knows.
- Destinations on one disk can't overlap: a destination that equals, contains or sits inside another job's destination on the same disk is refused (`destination-overlaps`), because a mirror run of one job would delete the other's files.
- Each job has its own share row (`smb_shares`), created and deleted with the job in one transaction. Jobs don't share credentials.
- Changing the address or the user name needs the password again (`password-required`), so a saved password is never sent to a host it wasn't given for. On edit, an empty password keeps the saved one.

## Consequences

- Each job is shown, run, failed and retried on its own; grouping happens per disk by its queue ([0003](0003-runs-queue-and-overlap.md)).
- The `devices` domain keeps its folder name, but the docs and code use "disk".
