# ZFS snapshots with `zfs`

Facts about creating, listing, destroying and holding snapshots with the `zfs` command, its machine-readable output and the OpenZFS versions each feature needs. Facts only; decisions belong to the Grilling.

Man pages: [zfs-snapshot](https://openzfs.github.io/openzfs-docs/man/master/8/zfs-snapshot.8.html), [zfs-destroy](https://openzfs.github.io/openzfs-docs/man/master/8/zfs-destroy.8.html), [zfs-list](https://openzfs.github.io/openzfs-docs/man/master/8/zfs-list.8.html), [zfs-hold](https://openzfs.github.io/openzfs-docs/man/master/8/zfs-hold.8.html), [zfsprops](https://openzfs.github.io/openzfs-docs/man/master/7/zfsprops.7.html).

## Create

- `zfs snapshot [-r] [-o property=value]… dataset@snapname…` ([zfs-snapshot](https://openzfs.github.io/openzfs-docs/man/master/8/zfs-snapshot.8.html)).
- A snapshot is read-only, point-in-time and takes almost no space at creation. It is created atomically.
- `-r` snapshots the dataset and all descendants; all snapshots of one command are taken atomically, in the same transaction group.
- Several `dataset@name` arguments in one command are also atomic.
- A snapshot name may contain letters, digits, `_`, `.`, `:`, `-` and space; the full name `dataset@name` is limited to 255 ASCII characters ([zfs, Dataset names](https://openzfs.github.io/openzfs-docs/man/master/8/zfs.8.html)).
- User properties (`-o name:key=value`) can be set at creation and can store app metadata, such as why the snapshot was taken ([zfsprops, User Properties](https://openzfs.github.io/openzfs-docs/man/master/7/zfsprops.7.html)). Sanoid and nas-sync do not use them.
- Snapshots need the pool imported. The man pages do not say a dataset must be mounted to be snapshotted; check on the host before relying on it.

## List

- `zfs list -t snapshot [-r] [-H] [-p] [-o name,creation,used,referenced,…] [-s property] [dataset]` ([zfs-list](https://openzfs.github.io/openzfs-docs/man/master/8/zfs-list.8.html)).
- `-H` drops the header and separates columns by a single tab; `-p` prints exact numbers (bytes, Unix seconds for `creation`). Together they are the stable script format.
- `-s creation` or `-S creation` sorts; `-d <depth>` limits recursion; `-o` picks columns, including user properties (`-o name:key`).
- `used` on a snapshot is the space freed if that snapshot alone were destroyed. It changes when neighbouring snapshots are destroyed, and is not the snapshot's size. `referenced` is the data the snapshot sees ([zfsprops: used, referenced](https://openzfs.github.io/openzfs-docs/man/master/7/zfsprops.7.html)).
- `zfs list -t snapshot` without a dataset lists every pool imported on the host, not only the USB disk's. A scoped query needs `-r <pool>` or the dataset name.
- `zfs list` is a read from pool metadata. On a large pool with many snapshots it can take seconds and may touch the disk if the metadata is not cached (see [reading-files](../../browse/research/reading-files.md)).
- `-j` JSON output exists in newer OpenZFS (see below). Older hosts only have the tab-separated text.

## Machine-readable output and versions

- OpenZFS 2.3.0 added JSON output (`-j`/`--json`, plus `--json-int` for numbers as integers) to `zfs list`, `zfs get`, `zfs mount`, `zfs version`, `zpool list`, `zpool get`, `zpool status` and `zpool version` ([2.3.0 release notes](https://github.com/openzfs/zfs/releases/tag/zfs-2.3.0), [PR #16217](https://github.com/openzfs/zfs/pull/16217), [zfs-list `-j`](https://openzfs.github.io/openzfs-docs/man/master/8/zfs-list.8.html)).
- The JSON carries an `output_version` object (`vers_major`, `vers_minor`) so a parser can detect format changes. Each property is an object with `value` and `source`.
- Without `--json-int`, values are strings and human-formatted (`"290K"` in the man page example); scripts should ask for integers ([zfs-list, Example 2](https://openzfs.github.io/openzfs-docs/man/master/8/zfs-list.8.html)).
- OpenZFS 2.2 and older (including 2.1, as shipped by Debian 12 and Ubuntu 22.04) have no `-j`. The portable format is `zfs list -Hp -t snapshot -o name,creation,used,referenced`. Tab separation is safe because snapshot names cannot contain tabs or newlines.
- Which release each distro ships is in the distro's package tracker, not in OpenZFS docs. The host's version is unknown to this research (see open questions).
- `zfs --version` (2.0 and later) prints userland and kernel module versions; they can differ ([zfs --version](https://openzfs.github.io/openzfs-docs/man/master/8/zfs.8.html)).

## Destroy

- `zfs destroy [-Rdnprv] dataset@snap[%snap][,…]` ([zfs-destroy](https://openzfs.github.io/openzfs-docs/man/master/8/zfs-destroy.8.html)).
- Destroy is irreversible. There is no trash.
- `-n -v` is a dry run: with `-p` it prints what would be destroyed and the space that would be reclaimed. This can power a confirmation screen.
- A comma list destroys several snapshots of one dataset in one command: `pool/ds@a,b,c`. A range is `pool/ds@a%c`.
- `-r` destroys the same-named snapshot on all descendants.
- A snapshot with a hold fails with "dataset is busy" unless the hold is released. `-d` marks the snapshot for deferred destroy: it is destroyed when the last hold or clone goes away.
- `-R` also destroys clones and is destructive beyond snapshots. A snapshot with a clone cannot be destroyed without `-R`.
- The man page does not say what destroy does when the snapshot's automounted `.zfs/snapshot/<name>` is in use by an open file; test on the host (see [reading-files](../../browse/research/reading-files.md)).
- Destroy frees space asynchronously; the pool property `freeing` shows the space still to be reclaimed ([zpoolprops: freeing](https://openzfs.github.io/openzfs-docs/man/master/7/zpoolprops.7.html)). On a slow USB disk a large destroy keeps the disk busy after the command returns.

## Hold

- `zfs hold [-r] tag snapshot…`, `zfs holds [-rHp] snapshot…`, `zfs release [-r] tag snapshot…` ([zfs-hold](https://openzfs.github.io/openzfs-docs/man/master/8/zfs-hold.8.html)).
- A hold is a named tag on one snapshot. While any hold exists, `zfs destroy` of it returns `EBUSY`. A snapshot can have several holds; tags are unique per snapshot.
- `-r` applies to the same-named snapshot on descendants.
- `zfs list -o userrefs` shows the number of holds on a snapshot ([zfsprops: userrefs](https://openzfs.github.io/openzfs-docs/man/master/7/zfsprops.7.html)).
- Holds are stored in the pool, so they survive export and import.
- Sanoid's pruning calls `zfs destroy` without checking holds; a held snapshot makes that destroy fail and sanoid logs a warning and moves on (see [sanoid](sanoid.md)).

## Clones, rollback and send

- `zfs clone` creates a writable dataset from a snapshot and keeps the snapshot from being destroyed ([zfs-clone](https://openzfs.github.io/openzfs-docs/man/master/8/zfs-clone.8.html)). The `clones` property of a snapshot lists them.
- `zfs rollback` discards all changes after a snapshot and destroys newer snapshots with `-r` ([zfs-rollback](https://openzfs.github.io/openzfs-docs/man/master/8/zfs-rollback.8.html)). It is destructive and out of scope unless the Grilling decides otherwise.

## Permissions

- Creating, listing and destroying snapshots need root, or delegated permissions given with `zfs allow` (`snapshot`, `destroy`, `mount`, `hold`, `release`) ([zfs-allow](https://openzfs.github.io/openzfs-docs/man/master/8/zfs-allow.8.html)).
- The `snapshot` and `destroy` permissions each require the `mount` permission as well. On Linux, the acts of `mount`, `unmount`, `mountpoint`, `canmount`, `rename` and `share` cannot be delegated, because only root may change the mount namespace ([zfs-allow](https://openzfs.github.io/openzfs-docs/man/master/8/zfs-allow.8.html)).
- Delegations are stored as dataset properties in the pool, so they travel with the disk.
- Whether the backend runs as root is a platform question: see `docs/platform/`.

## Running `zfs` from Node.js

- Use `child_process.execFile` with an argument array, never a shell string, so snapshot names cannot inject commands ([Node.js child_process](https://nodejs.org/api/child_process.html#child_processexecfilefile-args-options-callback)).
- An argument array still passes a name starting with `-` to `zfs`, which could read it as an option. The man pages do not document `--` as an end-of-options marker, so names given by the user need checking against the allowed character set and a leading `-` before use.
- A long `zfs destroy` or `zfs list` holds a process for as long as the disk takes; set a timeout and expect `zfs` to be uninterruptible while it waits on I/O.
