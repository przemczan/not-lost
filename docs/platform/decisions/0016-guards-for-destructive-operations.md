# 0016: Guards for destructive operations

Before every operation that can destroy data, the root helper checks the target again itself: it must be a USB disk NotLost manages, or one being prepared (a USB disk NotLost doesn't manage yet enters Prepare by being wiped), and never an internal disk, a system pool or anything the system has mounted. Wiping a disk, destroying a pool, a dataset or a zvol, shrinking a zvol and replacing a mirror disk also need a typed confirmation. The helper issues it, checks it and uses it up. Each of these writes an audit entry that names the target by its identity. The installer installs `gdisk` for `sgdisk` and checks for `wipefs`, `lsblk` and `udevadm`. Decided for the Manage disk Initiative on 8 December 2026.

This supersedes in part [0002](0002-secrets-and-audit-log.md) (which actions the audit log records, and what an entry holds), [0003](0003-runtime-and-root-access.md) (the allow-list) and [0006](0006-layout-backups-and-host-tools.md) (the host tools). It uses the ports of [0015](0015-file-system-port.md) and the terms of [devices 0006](../../devices/decisions/0006-disks-pools-and-partitions.md).

## Context

[0003](0003-runtime-and-root-access.md) makes the helper the only root process and has it check every argument against what the host reports. The [helper spec](../helper-spec.md#known-targets) changes only **known** targets: a pool by its stored GUID, a USB device by its stored fingerprint, never a system pool. Until now the most destructive operation was destroying a snapshot.

The Manage disk Initiative adds operations that wipe a whole disk, destroy a pool or a dataset with everything in it, and write over a device. The disk being prepared isn't known yet: it has no `disks` row, and it may hold another system's data. A mistake here can't be undone, and the helper runs as root on a NAS whose internal disks hold the user's data and the system. The Initiative asks that only USB disks NotLost manages, or one being prepared, are ever touched, and that every step that destroys data asks for an explicit confirmation and is written to the audit log.

Today's confirmations ("Import anyway" with `confirmed: true` in [devices 0003](../../devices/decisions/0003-pool-import.md), `confirmOther` for snapshots) are checked by the server only. The helper doesn't see them.

## Options weighed

- Where the target check lives: in the server; in the helper; both.
- What makes a disk safe to touch: its USB path in sysfs; a stored `disks` row; the user's choice in Prepare, remembered by the helper; all of them together.
- Confirmation: a `confirmed: true` flag checked by the server; the typed text sent with the request and compared by the helper against its own view of the target; a confirmation the helper issues with a preview, which the request then hands back with the typed text.
- Which operations need typed text: every destructive one; only those that destroy a whole disk, pool, dataset or zvol, or take a disk out of a pool.
- Partitioning tool: `sgdisk` (gdisk); `parted`; `sfdisk` (util-linux).

## Decision

### The helper checks every destructive target

The check is in the helper, at every request, under the target's lock, just before the host command. The server checks too, for good messages, but the helper doesn't trust it ([0003](0003-runtime-and-root-access.md)). The helper reads only the host and the database (read-only), never a path or a device name from the request.

**A disk** (wipe, partition table, the new device of a pool or mirror) is named by its USB bus id only. The helper:

1. Finds its block device through its own `usb.list` lookup of that bus id, as `usb.spinDown` does. A disk that isn't behind a USB device in sysfs (SATA, NVMe, virtio, an SD slot) can't be named at all.
2. Requires, by operation, what the disk is. Its fingerprint in a `disks` row makes it a **stored Disk**; the helper's in-memory "bound since start" set doesn't count here.
   - **Wipe** takes a USB disk that isn't a stored Disk. A successful wipe makes it [being prepared](#a-disk-being-prepared). Wiping a stored Disk means removing it from NotLost first.
   - **Partition table**, and the new device of a pool or a mirror, take a disk being prepared only.
3. Refuses it (`NotAllowed`, reason `target-in-use`) when any partition of it, or the disk itself:
   - is the source of any mount in `/proc/self/mountinfo` (by major:minor, so a mount by UUID or label is caught),
   - is in `/proc/swaps`,
   - has holders in `/sys/class/block/<name>/holders` (LVM, md RAID, dm-crypt),
   - is a device of an imported pool (`pool.listImported` devices), other than the pool the operation is about.
4. Refuses it (`NotAllowed`, reason `target-system`) when any partition of it belongs to a system pool, the pool holding `/` or one in `NOTLOST_PROTECTED_POOLS`, imported or not (`zpool import` lists an exported one). This runs first, before the table lookup, as for pools today. A NAS that boots from a USB disk keeps that disk out of reach.
5. Builds every device path itself: `/dev/<name>` for `wipefs` and `sgdisk`, the stable `/dev/disk/by-id/` or `/dev/disk/by-partuuid/` path for ZFS ([0015](0015-file-system-port.md)).

**A pool** (destroy, scrub, attach, replace) must pass today's checks (not a system pool, imported, known by its GUID). Now **every device of the pool** must also resolve to a stored Disk's USB device or to a disk being prepared, and for attach and replace the new device to a disk being prepared. A pool Prepare created can so be destroyed before its Disk is added, if Prepare is backed out. A pool that has gained a device on an internal disk, from a shell, is refused (`target-system`). A device that is missing (a degraded Mirror) is allowed when its vdev GUID is a stored member's ([devices 0006](../../devices/decisions/0006-disks-pools-and-partitions.md)).

**A dataset or zvol** (destroy, rename, shrink) must be a [known dataset](../helper-spec.md#known-datasets). Destroy is refused for a pool's root dataset (that is pool destroy). It is also refused (`target-in-use`) when the target or anything below it is mounted anywhere other than its own ZFS mountpoint (a bind mount found in mountinfo by source), when a zvol below it has holders or a mount, or when the pool has a running rsync or an open file stream (`Busy`, as `pool.export` today).

The host commands keep their own safety nets: `wipefs` and `sgdisk` never get `--force`, so the kernel's exclusive open refuses a device in use; `zpool create`, `destroy`, `attach` and `replace` and `zfs destroy` never get `-f`; `zfs destroy` gets `-r` but never `-R`, so a clone in another dataset makes it fail instead of going too.

### A disk being prepared

- A USB disk becomes **being prepared** when a `disk.wipe` on it succeeds: the helper adds its fingerprint and bus id to an in-memory set, as it does today for disks it bound (`noteBound`).
- A disk being prepared may then get a partition table, a new pool, or be the new device of a mirror, with no further typed confirmation. Its signatures are gone, so writing to it destroys nothing. The helper checks that before each step: `wipefs --no-act` must find no signature on the device it writes.
- It stops being prepared when it is added as a Disk (it is then known by its `disks` row), when it is no longer listed by `usb.list`, or when the helper restarts. After a restart the user starts Prepare again, which wipes an empty disk in a moment.
- A pool the helper creates is noted as imported by the helper (`noteImported`), so the server can add its Disk.
- Writing a partition table on a managed Disk, to use free space beside its pools, isn't in v1. _Superseded in part by [platform 0017](0017-adding-a-pool-to-an-added-disk.md): Add a pool writes one new Partition into free space of an added GPT Disk, under its own guard, and never a new table._

### Typed confirmations

These operations need one, because they can't be undone and destroy a whole disk, pool, dataset or zvol, or take a disk out of a pool:

| Operation                       | The user types                                                            | Preview the helper answers                                                                                                           |
| ------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `disk.wipe`                     | the disk's name as Prepare shows it: its model, else its USB product name | bus id, fingerprint, model, size; each partition with its size and file system; pools found on it by name                            |
| `pool.destroy`                  | the pool's name                                                           | name, GUID, size and allocated; its Disks; the count of datasets, zvols and snapshots                                                |
| `dataset.destroy`               | the dataset's full name                                                   | every dataset, zvol and snapshot that goes (`zfs destroy -nvp -r`), and the bytes freed                                              |
| `zvol.destroy`                  | the zvol's full name                                                      | the same                                                                                                                             |
| `zvol.resize` to a smaller size | the zvol's full name                                                      | its size now and after                                                                                                               |
| `pool.replaceMirrorDisk`        | the pool's name                                                           | the pool; the member that leaves, by its Disk and vdev GUID; the new device                                                          |
| `partition.clearDestroyedPool`  | the old pool's name, as the helper read it from the label                 | the disk; the Partition by number, unique id and size; the old pool's name and GUID ([0017](0017-adding-a-pool-to-an-added-disk.md)) |

No typed confirmation for the rest, each for a reason: a partition table, a new pool or a new mirror device goes only on a disk being prepared, which was wiped with one. A rename, a property change, a scrub, an export or a grown zvol destroys nothing. Snapshot removal keeps its own confirmations ([snapshots 0003](../../snapshots/decisions/0003-protection-and-removal.md), [0005](../../snapshots/decisions/0005-snapshots-per-dataset.md)), and "Import anyway" keeps `confirmed: true` ([devices 0003](../../devices/decisions/0003-pool-import.md)).

**How it travels:**

1. The server asks the helper for a confirmation: `confirmation.issue { operation, target }`. The helper runs the target checks above, builds the preview from the host, and answers `{ confirmationId, phrase, preview, expiresAt }`.
2. The screen shows the preview and asks the user to type the phrase. The screens Task designs the dialog.
3. The destructive request carries `confirmation: { id, typed }` in its arguments ([0013](0013-helper-protocol.md)). The server passes the typed text on as it is and doesn't compare it itself, so there is one place that decides.
4. Under the target's lock, before any host command, the helper checks that the confirmation exists, hasn't expired and hasn't been used; that it was issued for this operation and this target; that `typed`, trimmed of surrounding spaces, equals the phrase exactly (names are case-sensitive); and that a preview built now has the same target identity and the same set of things that go (sizes may drift, names may not). Otherwise it refuses with `NotAllowed` and the reason `confirmation-required`, `confirmation-mismatch`, `confirmation-expired` or `confirmation-stale`.

**Lifetime:** 5 minutes from issue, used up by the first request that names it, whether that succeeds or fails. It is held in the helper's memory only, so a helper restart drops it. At most 16 are open at once; issuing another drops the oldest.

Issued by the helper rather than checked from the request alone, because the confirmation is then tied to what the user saw. A disk swapped in the same port, a new snapshot or dataset under the target, or a pool renamed between the dialog and the click makes it stale instead of letting it go through. A confirmation also can't be used twice by a retry or a loop. It doesn't stop a compromised web process, which can ask for a confirmation and type the phrase itself. Against that, the bound is the target check: only managed USB disks or one being prepared, never an internal disk or a system pool.

### Audit log

Every operation in the confirmation table writes an audit entry ([0002](0002-secrets-and-audit-log.md)) through the server's `audit.record(...)`, in the same flow, when the helper ran the host command, on success and on failure.

| Action                | Written for                                                                                           |
| --------------------- | ----------------------------------------------------------------------------------------------------- |
| `disk-wipe`           | `disk.wipe`                                                                                           |
| `pool-destroy`        | `pool.destroy`                                                                                        |
| `dataset-destroy`     | `dataset.destroy`                                                                                     |
| `zvol-destroy`        | `zvol.destroy`                                                                                        |
| `zvol-shrink`         | `zvol.resize` to a smaller size                                                                       |
| `mirror-disk-replace` | `pool.replaceMirrorDisk`                                                                              |
| `partition-clear`     | `partition.clearDestroyedPool` ([0017](0017-adding-a-pool-to-an-added-disk.md))                       |
| `pool-add`            | `pool.create` on a stored Disk ([0017](0017-adding-a-pool-to-an-added-disk.md)), with no confirmation |

Each entry holds:

- **who**: the admin account, as for every entry.
- **what**: the action, and when.
- **target identity**: the Disk (`disk_id`, `disk_name`) when the target is on a managed Disk; the Pool (`pool_id`, `pool_name`) when it is in a Pool ([devices 0006](../../devices/decisions/0006-disks-pools-and-partitions.md)). The `detail` names what can't be looked up later: for a disk being prepared, which has no `disks` row, its fingerprint, model, size and bus id; for a pool, its GUID; for a dataset or zvol, its full name.
- **what went**: in `detail`, the preview's summary, such as "3 datasets, 1 zvol, 42 snapshots, 1.2 TB" or the partitions and pools a wipe removed.
- **outcome**: `succeeded` or `failed`, with the host's message on failure, and the confirmation id, which the helper's journal line also carries.

A request refused before any host command ran (a guard, a wrong or expired confirmation) writes no audit entry: nothing was touched. The helper logs every request, refused ones included, to the journal with the operation, the target identity, the confirmation id and the outcome, as the [helper spec](../helper-spec.md#transport-and-framing) says for all requests. The typed text isn't logged. The journal is the record the web process can't write to, so it still holds what happened if a compromised web process skips its audit entry.

### Host tools

- **`sgdisk`** (Debian package `gdisk`): the installer and `notlost setup` install it with apt, as they do `hdparm`. It writes the GPT: `sgdisk --clear --new=<n>:0:<end> --typecode=<n>:<guid> … /dev/<disk>`, and `sgdisk --zap-all` in a wipe, which clears both GPT copies and the protective MBR.
- **`wipefs`** and **`lsblk`** (util-linux) and **`udevadm`** (systemd): always present on a supported host, checked by `notlost doctor` and never installed. `wipefs --all` (never `--force`) removes signatures, and `wipefs --no-act --json` lists them. `lsblk --json --bytes` reads a disk's partitions. `udevadm settle` waits for `/dev/disk/by-partuuid/` links after a partition table is written.
- `zpool labelclear` is part of ZFS, which stays checked and never installed.

**Why `sgdisk`:** it does each step as argv flags in one call with no prompts, which suits the runner (argv only, no shell, no stdin). It writes GPT only, which is what the storage model uses for Partitions and their unique ids. It sets each partition's type and unique id directly, and `--zap-all` clears the backup GPT at the end of the disk, which a plain wipe of the start misses. It knows nothing of file systems, so it can't resize or format anything. `parted` was weighed: in script mode (`-s`) it picks default answers to its own questions without saying so, its unit rounding needs care to get exact alignment, and it carries file-system and MBR features NotLost must never use. `sfdisk` is already present on every host, but it takes its layout as a script on stdin, a second input format to build and escape, and the runner has no stdin.

## Consequences

- An internal disk, the system pool and a mounted or held device can't be wiped, partitioned or destroyed through the helper, whatever the web process asks. The checks are security code and get refusal tests per rule, as [0003](0003-runtime-and-root-access.md) asks.
- Every destructive request takes two round trips to the helper, issue and use, and the user has 5 minutes between them.
- The helper keeps two more in-memory sets: disks being prepared and open confirmations. A helper restart drops both, so the user starts Prepare again or confirms again.
- A wipe isn't a secure erase. The UI says the disk's data will be removed, not destroyed beyond recovery.
- `deploy/lib/host-tools.sh`, the installer and `notlost setup` and `doctor` gain `gdisk`, `wipefs`, `lsblk` and `udevadm` in the Task that adds the disk-preparation port. The helper unit's sandbox must let `wipefs`, `sgdisk` and `udevadm settle` run: `DeviceAllow=block-sd rw` and `CAP_SYS_ADMIN`, which re-reading a partition table needs, are there already. That Task checks it on a real host and updates the [deployment spec](../deployment-spec.md).
- The error line's `reason` gains the codes above. `source-empty` is no longer the only one.
