# 0001: Reading files through the helper

The root helper reads files and directories, through new read-only allow-listed operations. The web process never opens a file on a disk. Live files are read from the mounted dataset and snapshot files from `.zfs/snapshot/<name>`.

## Context

The web process is unprivileged and the helper has no file reads ([platform 0003](../../platform/decisions/0003-runtime-and-root-access.md), [0013](../../platform/decisions/0013-helper-protocol.md)). Files that `rsync` wrote keep their owners and modes, so only root reads all of them ([research](../research/reading-files.md)).

## Options weighed

- Reader: the root helper with read-only operations; the web process in a group with read access; the web process with `CAP_DAC_READ_SEARCH`.
- Snapshot access: `.zfs/snapshot/<name>`; a clone; `zfs send`.

## Decision

- New helper operations: list a directory, stat an entry, and stream a regular file (with an optional byte range). All are read-only.
- Each request names a disk, a view (live or a snapshot name) and a path relative to the pool's mounted datasets. The helper builds the absolute path itself. It checks that the snapshot name is in `zfs list` for that pool, rejects NUL bytes and `..`, and resolves every path component without following symlinks, then checks with `fstat` that it is a regular file inside the view's mount.
- Live view reads the dataset's mountpoint. Snapshot view reads `<mountpoint>/.zfs/snapshot/<name>`. No clone is made, and the app does not change `snapdir` (a host with `snapdir=disabled` shows the error).
- Streams are owned by the helper's connection: when the web process closes it, the helper closes the file.

## Consequences

- Reading is read-only, but live reads may update `atime` on the disk.
- The helper's read code is security code and needs its own tests, including traversal and symlink races.
- The exact operation list and argument rules are in the [helper spec](../../platform/helper-spec.md). The helper's behaviour with open files during a forced export or a destroy is tested on a real host then.
