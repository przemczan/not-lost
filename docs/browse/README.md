# Browse

Browsing files in a pool on the USB disks, live and inside a snapshot. Read it for the domain's decisions and open questions. The reference tool `nas-sync` has no file browsing, so there is no nas-sync note.

## Links

- [Spec](spec.md)
- [Research: reading files](research/reading-files.md): live and `.zfs/snapshot` access, preconditions, sync and export interaction, large directories and safe downloads.

## Decisions

- [0001: Reading files through the helper](decisions/0001-reading-files-through-the-helper.md): read-only helper operations; live and `.zfs/snapshot` paths.
- [0002: Waking, leases and open streams](decisions/0002-waking-leases-and-open-streams.md): browsing does not wake a disk; 10-minute lease; streams aborted when browsing ends. Superseded in part by [devices 0007](../devices/decisions/0007-waking-leases-and-degraded-pools.md): the session and its lease are per pool.
- [0003: Downloads and read-only browsing](decisions/0003-downloads-and-read-only.md): single-file download only; no preview, restore, comparing or file history.
- [0004: Listing, symlinks and unreadable entries](decisions/0004-listing-symlinks-and-unreadable-entries.md): sorted pages, 50,000 entry cap, symlinks never followed.
- [0005: Encrypted disks and the snapshot view](decisions/0005-encrypted-disks-and-snapshot-view.md): encrypted disks locked; snapshot view across the pool's datasets. Amended by 0006.
- [0006: The dataset scope](decisions/0006-dataset-scope.md): browse the whole disk or one dataset with its own snapshots; a dataset without the snapshot points to the datasets below it that hold it. Superseded in part by [devices 0007](../devices/decisions/0007-waking-leases-and-degraded-pools.md) and [snapshots 0006](../snapshots/decisions/0006-snapshots-on-a-pool.md): one session per pool, whole-pool scope.

## Open questions

Each question names the decision Task expected to settle it, or says it is deferred.

1. Deferred: folder download, file preview, restore, comparing a snapshot with the live state, and a file's history across snapshots (later Tasks, see [0003](decisions/0003-downloads-and-read-only.md)).
2. Deferred: encrypted disks (later Task, see [0005](decisions/0005-encrypted-disks-and-snapshot-view.md)).
3. What do a pool export or a snapshot destroy do to a mounted snapshot with open files, and a forced export to open descriptors? Test on a real host when the helper is built. (no Task)

What the browser screen looks like, and how the user switches between live and snapshot view, is decided in the [v1 screen map](../design/screens.md#disk--files).
