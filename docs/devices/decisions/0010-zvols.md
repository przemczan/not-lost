# 0010: Zvols

A Pool's zvols (ZFS block volumes) are listed on the Pool page's Zvols tab. A zvol can be created with a size, thin or thick, grown, shrunk, renamed and destroyed, and its compression and read-only changed in the Properties drawer. Shrinking and destroying need a typed confirmation and write an audit entry. Decided for the Manage disk Initiative on 8 December 2026.

It uses the file-system port of [platform 0015](../../platform/decisions/0015-file-system-port.md) (`createZvol`, `resizeZvol`, `destroy`) and the guards of [platform 0016](../../platform/decisions/0016-guards-for-destructive-operations.md), and follows [0008](0008-datasets-create-rename-destroy.md) for rename and destroy and [0009](0009-dataset-properties.md) for properties. The screen is in [screens.md](../../design/screens.md#pool--zvols).

## Context

A zvol is a block device at `/dev/zvol/<pool>/<name>`, used by a VM, an iSCSI target or a file system made on it. NotLost never mounts one and no sync job copies into one. Growing a zvol loses nothing. Shrinking it cuts off whatever was past the new size, so it is as destructive as a destroy for that part. The helper sees a zvol's holders and mounts (of the zvol and its partitions) in sysfs and `/proc/self/mountinfo`, but not a process that only holds the device open.

## Options weighed

- Rename and destroy: separate `zvol.rename` and `zvol.destroy`; reuse `dataset.rename` and `dataset.destroy` for both kinds; reuse `dataset.rename` only.
- Thin provisioning: offer it; always thick.
- Block size: offer `volblocksize`; leave it to ZFS.
- Size check: compare with the Pool's free space first; let ZFS answer.
- Shrink: allow with a warning; allow with a typed confirmation; refuse.
- A zvol held open by a process: find the process; refuse only what the helper can see.

## Decision

### Rename

- A zvol is renamed through `dataset.rename`, which takes a filesystem or a zvol. The new parent must be a filesystem. The mount-path rule is skipped for a zvol, as it mounts nowhere.
- Its retention policy moves with it, as a dataset's does.
- The rename dialog warns that its `/dev/zvol/...` path changes, so whatever uses that path must be pointed at the new one.

### Destroy

- `dataset.destroy` refuses a zvol and `zvol.destroy` takes only a zvol, so the audit action (`dataset-destroy` or `zvol-destroy`) and the preview always match the kind.
- `zvol.destroy` is `zfs destroy -r`, which takes the zvol's snapshots with it. The preview lists them and the bytes freed.
- A destroy that succeeds deletes the zvol's retention policy.

### Create

- **Thin:** `zfs create -s` when Thin provisioned is ticked. A zvol is listed as Thin when its `refreservation` is below its `volsize`.
- **Block size:** `volblocksize` is never set (no `-b`); ZFS picks it. Never `-p`: the parent must be an existing filesystem, not a zvol.
- **Size:** a whole number of MiB, at least 1 MiB (`invalid-size`). The free space isn't checked beforehand; ZFS's "out of space" message is shown as it is.
- Create needs no confirmation and writes no audit entry.

### Resize

- The helper reads the size now under the Pool's lock. The same size is refused (`same-size`).
- **Growing** needs no confirmation and writes no audit entry.
- **Shrinking** needs a typed confirmation (the full name). Its identity is the Pool's GUID and the name, with `<name>@<size now>→<size after>` as what goes, so a confirmation goes stale (`confirmation-stale`) when the zvol was resized after it was issued. Asking a confirmation for a grow is refused (`not-a-shrink`).
- The shrink warning says that data past the new size is lost and that NotLost can't see a VM or an iSCSI target holding the device open.

### In use

- Shrink, rename and destroy are refused with `target-in-use` when the zvol or one of its partitions has holders or is mounted or in swap, and with `Busy` while the Pool is used by a run or a file stream.
- A process holding the device open isn't seen. `zfs destroy` then fails on its own with "busy", which is shown and audited as a failure.

### Runs and browsing

- Shrink and destroy are refused with `run-active` during a run and with `browse-open` while the Pool is browsed, unless the request ends browsing.
- Create and grow skip that check.
- No sync job can copy into a zvol, so there is no jobs warning.

### Audit

- `zvol-destroy` and `zvol-shrink` are written whenever the helper ran the command, on success or failure: the Pool, its Disks, the full name, what went or the sizes before and after, the confirmation id, and the host's message on failure.
- A refusal before any command writes none.

## Out of scope

- `volblocksize` and other ZFS-only properties: they would go on `ZfsPort`.
- Finding the process that holds a zvol open.
