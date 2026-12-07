# Helper spec

The root helper (`apps/helper`) is the only process that runs privileged host commands. This file is its security boundary: the exact operations it accepts and the rules for their arguments. It follows [0003](decisions/0003-runtime-and-root-access.md) and [0013](decisions/0013-helper-protocol.md). The wire schemas are in `packages/contracts/src/helper/` (`helperOperations` maps each operation to its arguments, result, kind and whether it mutates); the typed client is in `apps/server/src/helper/`.

## Changing the allow-list

A Task that needs a new operation or a changed argument rule edits this file, the contracts and the helper, and adds the refusal test for the new rule, all in the same change. An operation or rule that is not written here does not exist.

## Transport and framing

- **Socket.** The helper listens on fd 3 when systemd passes it (`LISTEN_PID` is the helper's pid and `LISTEN_FDS` is 1). Otherwise it creates `NOTLOST_HELPER_SOCKET` with mode 0600, owned by `NOTLOST_HELPER_PEER_USER`. Either way the socket must belong to that user: the unit sets it to the socket's `SocketUser`, and the helper resolves its uid at start with `getent passwd`, since sysusers picks the uid per host. Dev and tests use that path. With a passed fd the helper cannot read the socket's mode from the fd, so the unit's `ListenStream=` must equal `NOTLOST_HELPER_SOCKET`; the helper `stat`s that path.
- **Peer check.** Node has no `SO_PEERCRED` and the supply-chain rules rule out a native addon, so the check is the socket's permissions: the Installer sets `SocketUser=notlost` and `SocketMode=0600`. At start the helper refuses to serve if the socket is group- or world-accessible or has an unexpected owner. It will not replace a file that is not a socket.
- **One request per connection.** The request is one line, `{"operation": "...", "arguments": {...}}`, at most 64 KiB, complete within 5 s (`TimedOut` otherwise). At most 64 connections are open at once; further ones are dropped. A client must never half-close (`socket.end()`) after writing: the helper treats that as the client leaving.
- **Reply lines** (newline-delimited JSON, discriminated by `type`):
  - `result`, or `error {code, message, reason?}`; `reason` is a finer cause of a refusal the caller acts on, only `source-empty` in v1
  - `run {handle}`, then `event {seq, event}`…, then `end {result}`
  - `entries {entries}`…, then `end {truncated}`
  - `file {size, range}`, then raw bytes until the helper closes the connection. This is the one exception to NDJSON: base64 would add a third to multi-GB downloads. If fewer bytes than `range.length` arrive, the client treats it as an error.
- **Timeouts.** Unary operations are aborted after 60 s (5 min for `zpool.import`, `zpool.importForce`, `zpool.export` and `zfs.destroySnapshots`) and answered `TimedOut`; the table is `operationTimeoutMs` in `@notlost/contracts`, and the server's client waits 5 s longer, so it hears that `TimedOut` instead of giving up first. Runs have none: they belong to the helper. A `files.read` stream is closed after 60 s without the client reading.
- **Error codes:** `UnknownOperation`, `InvalidArguments`, `NotFound`, `NotAllowed`, `Busy`, `PoolInUseElsewhere`, `CommandFailed`, `TimedOut`, `Cancelled`, `SecretKeyUnavailable`, `Internal`. Typed host errors map onto these. An unexpected error is `Internal` with a fixed message: details stay in the journal.
- **Logging.** pino to stdout (journald): operation, outcome (`ok`, `refused`, `failed`), code and duration for every request, refused ones included. Arguments are never logged for `secrets.*` or `smb.mount`, and never the password anywhere.

## Known targets

A pool or USB device may be changed only if it is **known**:

- a `disks` row matches it (the pool's GUID, never its name, which another pool can share; or the USB fingerprint: vendor, product and serial), or
- the helper itself bound or imported it since it started (an in-memory set, so Add disk can back out).

The helper reads `disks` and `smb_shares` through `listKnownDisks(db)` and `readSmbShare(db, id)` from `@notlost/core`. They select **identity columns only**: no job, run or settings data. The database is opened read-only for each check, so the helper never holds a stale cache.

**System pools are never touched**: the pool holding `/` and every pool in `NOTLOST_PROTECTED_POOLS`. This check runs **before** the table lookup, so it holds even when a `disks` row names one.

## Names and paths

- Every pool, dataset, snapshot, busId and GUID matches its ZFS or sysfs syntax, has no NUL, no leading `-` and a capped length (pool 128, dataset 255, snapshot 255, busId 32, GUID 20 digits).
- Arguments are passed to commands as separate argv entries, never through a shell, so an injection string is only ever a literal.
- Unknown argument keys are refused (`InvalidArguments`).
- **Relative paths** (`files.*`, rsync): at most 4 KiB, `""` is the root; every part is non-empty, with no NUL, `.` or `..`.

## Allow-list

Mutating operations take a per-target lock (see [Locks](#locks-and-busy-checks)).

| Operation                                                   | Arguments → result                                                                                                  | Rules                                                                                                                                                                                     |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `helper.status`                                             | → version, protocol 1, keyPresent, runs                                                                             | none                                                                                                                                                                                      |
| `usb.list`                                                  | → devices                                                                                                           | read-only                                                                                                                                                                                 |
| `usb.status`                                                | busId → bound, unbound or absent                                                                                    | busId is listed by `listDisks()`                                                                                                                                                          |
| `usb.bind`                                                  | busId                                                                                                               | listed; mutating, locked per busId                                                                                                                                                        |
| `usb.unbind`                                                | busId                                                                                                               | listed, and its fingerprint is a known disk's or the helper bound it; mutating, locked                                                                                                    |
| `zpool.listImportable`, `zpool.listImported`, `zfs.version` | → pools, version                                                                                                    | read-only                                                                                                                                                                                 |
| `zpool.import`                                              | guid                                                                                                                | importable; never forced                                                                                                                                                                  |
| `zpool.importForce`                                         | guid                                                                                                                | importable, and the GUID is a known disk's ([devices 0003](../devices/decisions/0003-pool-import.md))                                                                                     |
| `zpool.export`                                              | pool                                                                                                                | imported, known (or imported by the helper), not a system pool; `Busy` while an rsync runs or a file stream is open on it                                                                 |
| `zfs.listDatasets`, `zfs.listSnapshots`                     | pool                                                                                                                | imported, known                                                                                                                                                                           |
| `zfs.listHolds`                                             | pool, name                                                                                                          | imported, known; the snapshot exists. (It takes the snapshot because the port lists holds per snapshot.)                                                                                  |
| `zfs.mount`, `zfs.unmount`                                  | dataset                                                                                                             | in `listDatasets` of a known, imported pool; `unmount` is refused (`Busy`) while a run or a file stream uses the pool                                                                     |
| `zfs.snapshot`                                              | pool, name, label?                                                                                                  | known pool; name matches `^notlost-(auto\|manual)-\d{8}T\d{6}Z$`; label at most 200 chars, no control characters                                                                          |
| `zfs.hold`, `zfs.release`                                   | pool, name                                                                                                          | known pool; the snapshot exists and has the `notlost-` prefix; the tag is always `notlost` ([snapshots 0003](../snapshots/decisions/0003-protection-and-removal.md))                      |
| `zfs.destroySnapshots`                                      | pool, names[1..500], dryRun → results, totalReclaimBytes                                                            | known pool; each name exists and has the `notlost-` prefix; uses `-r`, never `-R`                                                                                                         |
| `smb.mount`                                                 | shareId, mountId → mountPoint                                                                                       | the share row exists; both are UUIDs; the helper builds `<mount root>/<mountId>` (root `NOTLOST_SMB_MOUNT_ROOT`, mode 0700), mounts it read-only and returns the mount point              |
| `smb.unmount`, `smb.isMounted`                              | mountId                                                                                                             | the helper made the mount, and it shows in mountinfo. `smb.unmount` does not check runs: the Sync Task cancels a run first                                                                |
| `rsync.start`                                               | mountId, sourceSubpath, pool, destinationPath, mirror, excludes[≤100, each ≤1 KiB, no NUL or newline], dryRun → run | the source is under a live helper mount; the destination is relative and inside a dataset mountpoint of a known, imported, unlocked pool; the path rules apply; one run per pool (`Busy`) |
| `rsync.attach`                                              | handle, afterSeq? → run                                                                                             | replays buffered events after `afterSeq`, then continues live; `NotFound` for an unknown or expired handle                                                                                |
| `rsync.cancel`                                              | handle                                                                                                              | from any connection                                                                                                                                                                       |
| `rsync.list`                                                | → runs and their state                                                                                              | read-only                                                                                                                                                                                 |
| `files.list`                                                | pool, view (`"live"` \| `{snapshot}`), path → entries                                                               | see [Files](#files)                                                                                                                                                                       |
| `files.stat`                                                | same → entry                                                                                                        | same                                                                                                                                                                                      |
| `files.read`                                                | same + range? → file                                                                                                | same                                                                                                                                                                                      |
| `secrets.encrypt`                                           | shareId, address, username, plaintext ≤1 KiB → ciphertext                                                           | see [Secrets](#secrets)                                                                                                                                                                   |

## Result fields of the listings

- `usb.list` → `devices[]`: `busId`, `vendor`, `product`, `serial`, `bound`, `fingerprint`, and
  - `blockDevices`: the kernel names of the disks behind the device (`["sdb"]`); `[]` while unbound.
  - `model`: the first block device's model, trimmed; `null` when there is none.
  - `sizeBytes`: the first block device's size in bytes; `null` when there is none.
- `zpool.listImportable` → `pools[]`: `name`, `guid`, `state`, `heldElsewhere`, `devices`.
- `zpool.listImported` → `pools[]`: `name`, `guid`, `sizeBytes`, `allocatedBytes`, `freeBytes`, `health`, `devices`.
- `devices` (both pool listings) is the kernel names of the parent disks of the pool's leaf vdevs (`sdb1` is reported as `sdb`), without duplicates. A vdev that does not resolve to a block device under `/dev`, such as a file-backed test vdev, is left out.

These fields are read-only and additive: no operation or argument was added for them.

`zfs.destroySnapshots` answers the same shape in both modes, `{ results, totalReclaimBytes }`; `totalReclaimBytes` is `null` for a real destroy.

- `results[]`: one per name, `name`, `ok`, `message`, `reason`, `candidates`, `reclaimBytes`. A real destroy runs one command per name, so each failure keeps its own ZFS message; its `candidates` are empty and `reclaimBytes` is 0.
- `totalReclaimBytes`: for a dry run, the `reclaim` of the combined dry run over the names that passed, so a name refused on its own (a clone, missing) is left out. `zfs destroy -n` checks no holds; the server refuses a held snapshot before it asks. It counts the blocks adjacent snapshots share, which the sum of the per-name `reclaimBytes` misses. `null` for a real destroy, and for a dry run where no name passed.

## Host commands

What each operation runs on the host. Argument values are always separate argv entries ([Names and paths](#names-and-paths)); `PATH` is fixed to `/usr/sbin:/usr/bin:/sbin:/bin`.

| Operation                               | Host work                                                                                                                                                                                                                     |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `helper.status`, `secrets.*`, `files.*` | none (the key file, the database and the pool's mountpoint only)                                                                                                                                                              |
| `usb.list`                              | reads sysfs, no command: `/sys/bus/usb/devices` (`idVendor`, `idProduct`, `serial`), `/sys/bus/usb/drivers/usb` (bound), `<busId>:*/host*/target*/<h:b:t:l>/block/*` (block devices), `/sys/block/<name>/{size,device/model}` |
| `usb.status`                            | reads `/sys/bus/usb/devices` and `/sys/bus/usb/drivers/usb`, no command                                                                                                                                                       |
| `usb.bind`, `usb.unbind`                | writes the bus id to `/sys/bus/usb/drivers/usb/bind` or `unbind`, then reads the state back                                                                                                                                   |
| `zfs.version`                           | `zfs version`                                                                                                                                                                                                                 |
| `zpool.listImportable`                  | `zpool import [-d <dir>]…` with no pool argument (its config tree gives the vdevs), then resolves vdevs through `/dev` and `/sys/class/block`                                                                                 |
| `zpool.listImported`                    | `zpool list -Hp -o name,guid,size,allocated,free,health` (the sizes), then one `zpool status -P -L` of all pools when any is imported (the vdevs), then the same resolution                                                   |
| `zpool.import`, `zpool.importForce`     | `zpool import [-f] [-d <dir>]… <guid>`                                                                                                                                                                                        |
| `zpool.export`                          | `zpool export <pool>`                                                                                                                                                                                                         |
| `zfs.listDatasets`                      | `zfs list -Hp -r -t filesystem -o name,mounted,mountpoint,canmount,encryption <pool>`                                                                                                                                         |
| `zfs.listSnapshots`                     | `zfs list -Hp -t snapshot -r -s creation <pool>`                                                                                                                                                                              |
| `zfs.listHolds`                         | `zfs holds -H -r <pool>@<name>`                                                                                                                                                                                               |
| `zfs.mount`, `zfs.unmount`              | `zfs mount <dataset>`, `zfs unmount <dataset>`                                                                                                                                                                                |
| `zfs.snapshot`                          | `zfs snapshot -r [-o notlost:label=<label>] <pool>@<name>`                                                                                                                                                                    |
| `zfs.hold`, `zfs.release`               | `zfs hold -r notlost <pool>@<name>`, `zfs release -r notlost <pool>@<name>`                                                                                                                                                   |
| `zfs.destroySnapshots`                  | one `zfs destroy [-nvp] -r <pool>@<name>` per name (`-nvp` for a dry run); a dry run then runs one `zfs destroy -nvp -r <pool>@<a>,<b>,…` over the names whose own dry run passed, none when no name passed                   |
| `smb.mount`, `smb.unmount`              | `mount.cifs <unc> <mountPoint> -o ro[,domain=<domain>]` (credentials in the environment, never argv), `umount <mountPoint>`                                                                                                   |
| `smb.isMounted`                         | reads mountinfo, no command                                                                                                                                                                                                   |
| `rsync.start`                           | `rsync -a --partial --stats --info=progress2 --out-format=%i %n [--delete] [--dry-run] [--exclude=<p>]… -- <source>/ <destination>`; `rsync.attach`, `rsync.cancel` and `rsync.list` run none of their own                    |

## Locks and busy checks

These are the second line of defence behind [devices 0004](../devices/decisions/0004-operation-queue-and-leases.md).

- A mutating operation takes a lock on its target, `pool:<guid>` or `usb:<busId>`. A second mutating operation on the same target gets `Busy` and is never queued: queuing is the server's job.
- A running rsync or an open `files.read` stream marks its pool in use. `zpool.export` and `zfs.unmount` are then refused with `Busy`. Snapshot operations are allowed during a run.

## Runs

- **Empty-source guard.** `rsync.start` with `mirror` on refuses a source folder with no entries: `NotAllowed` with the reason `source-empty`, a dry run included, so the user sees it before a real run ([sync 0004](../sync/decisions/0004-rsync-options-and-deletion.md)). Without mirror an empty source is allowed.
- An rsync run belongs to the helper, not to a connection. A dropped connection leaves it alone; `rsync.cancel` calls the port's `cancel()`.
- Each run keeps a ring buffer of its last 10,000 events, numbered by `seq` from 1. Attaching with `afterSeq` replays what is buffered after it, then goes live, with no gap and no duplicate.
- A finished run and its result are kept for 24 h, at most 100 finished runs.
- On SIGTERM the helper cancels its runs, closes the listener and exits. The Sync Task marks those runs interrupted ([sync 0005](../sync/decisions/0005-failures-cancel-and-notices.md)). A helper restart loses all runs.

## Files

Follows [browse 0001](../browse/decisions/0001-reading-files-through-the-helper.md), [0004](../browse/decisions/0004-listing-symlinks-and-unreadable-entries.md) and [0005](../browse/decisions/0005-encrypted-disks-and-snapshot-view.md).

- The pool must be known, imported and not a system pool. A snapshot view needs a snapshot listed by `listSnapshots(pool)`.
- The view root is the dataset mountpoint, or `<mountpoint>/.zfs/snapshot/<name>` for a snapshot. Each path maps to the deepest dataset that contains it. A pool with an encrypted dataset gives `NotAllowed` ("locked").
- Opening a path: `lstat` every component and refuse symlinks; open with `O_NOFOLLOW|O_NONBLOCK` (and `O_DIRECTORY` for lists); check with `fstat` and `readlink /proc/self/fd/N` that the result is a regular file or a directory inside the view root. This closes symlink-swap races. FIFOs and devices are never opened.
- `files.list` returns at most 50,000 entries, in batches of 500, and `end.truncated` says if more existed. In a snapshot view, a path in a dataset that has no snapshot of that name (in `zfs list -t snapshot`) lists no entries with `end.notInSnapshot: true`; a dataset that has it but no `.zfs/snapshot/<name>` directory, as with `snapdir=disabled`, is `CommandFailed` with the host's error. Names that are not UTF-8 are listed with `nameIsUtf8: false` and their bytes in `nameBase64`, and cannot be read.
- `files.read` takes an optional `range {start, length?}`. Closing the connection closes the file descriptor.

## Secrets

Follows [0002](decisions/0002-secrets-and-audit-log.md).

|              | Format                                                                                                                                                                                                                         |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Key file** | `/etc/notlost/credentials/master.key` (`NOTLOST_KEY_PATH`): one line holding the base64 of 32 random bytes, mode 0600, owned by root. The Installer creates it. The helper refuses a key file with other permissions or owner. |
| **Cipher**   | AES-256-GCM with `node:crypto`, a random 12-byte nonce per encryption.                                                                                                                                                         |
| **Blob**     | `v1.<base64 nonce>.<base64 ciphertext+tag>`, stored in `smb_shares.encrypted_password`.                                                                                                                                        |
| **AAD**      | The UTF-8 of `JSON.stringify(["notlost:smb-share", id, address, username])`. A JSON array, not colon-joined text, because an address or username can contain `:`.                                                              |

- The AAD binds a password to its share. A compromised web process, the only database writer, cannot point a stored password at its own server or copy it into another row: decryption fails.
- **Changing a share's address or username means typing the password again**, because the AAD changes.
- The server cannot read the key, so it encrypts through `secrets.encrypt`, which never decrypts. `migrate-nas-sync` is no exception: its one-shot runs as the service user and encrypts through `secrets.encrypt` ([sync 0007](../sync/decisions/0007-nas-sync-import.md)).
- Only `smb.mount` decrypts. The password goes into the environment of `mount.cifs` (`PASSWD`, with `USER`), never into argv. It is never logged, returned or written.
- A missing or badly permissioned key gives `SecretKeyUnavailable` for secret operations only; `helper.status` reports `keyPresent`.

## Environment

| Variable                   | Default                               | Meaning                                                                                           |
| -------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `NOTLOST_HELPER_SOCKET`    | `/run/notlost/helper.sock`            | The socket path. The server reads the same variable.                                              |
| `NOTLOST_HELPER_PEER_USER` | unset (the unit: `notlost`)           | The one user that may connect, by name: the socket's owner. Unset, root or the helper's own user. |
| `NOTLOST_DATABASE_PATH`    | `/var/lib/notlost/notlost.db`         | The database, opened read-only.                                                                   |
| `NOTLOST_KEY_PATH`         | `/etc/notlost/credentials/master.key` | The key file.                                                                                     |
| `NOTLOST_SMB_MOUNT_ROOT`   | `/run/notlost/mnt`                    | Where SMB shares are mounted, one directory per mountId.                                          |
| `NOTLOST_PROTECTED_POOLS`  | empty                                 | Comma-separated pools the helper never touches, besides the pool holding `/`.                     |
| `NOTLOST_LOG_LEVEL`        | `info`                                | pino level.                                                                                       |

## Testing

`@notlost/helper/testing` exports `startTestHelper({ tmpDir })`: the real daemon on a temp socket with the fake host ports, a temp SQLite and a temp key file with the root check off. Every rule above has a refusal test next to its handler.
