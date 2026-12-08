# Browse spec

What NotLost v1 does with file browsing. Read it for the agreed scope and behaviour; open points are in the [README](README.md).

## v1 scope

- Browse the files in a pool as they are now (live), and inside any one snapshot ([0001](decisions/0001-reading-files-through-the-helper.md), [0005](decisions/0005-encrypted-disks-and-snapshot-view.md)).
- Browse the whole pool, or one dataset with its own snapshots ([0006](decisions/0006-dataset-scope.md), [devices 0007](../devices/decisions/0007-waking-leases-and-degraded-pools.md)).
- See name, type, size and modified time, and download single files ([0003](decisions/0003-downloads-and-read-only.md)).

## Behaviour

- **Reader**: the root helper, with read-only operations; the web process never opens a disk file.
- **Waking**: browsing does not wake a pool. A pool that isn't imported shows a Wake button, which wakes that pool; a browse session then holds a lease until 10 minutes after its last request ([0002](decisions/0002-waking-leases-and-open-streams.md)).
- **Ending**: when the session ends (by the user, by timeout, or to let a sleep or export go ahead), new reads are refused and open streams aborted. A snapshot being viewed cannot be removed or pruned. A sync run goes ahead while a pool is browsed.
- **Read-only**: nothing is written to a disk. Download is single files only, as an attachment with range support.
- **Listing**: sorted by name, pages of 500, up to 50,000 entries. Symlinks and special files are shown, never followed or opened; non-UTF-8 names cannot be downloaded; an unreadable entry shows an error badge ([0004](decisions/0004-listing-symlinks-and-unreadable-entries.md)).
- **Scope**: the whole pool, from the root dataset, or one mounted dataset from its mountpoint. Switching the scope opens its root live. A mountpoint change is refused while browsing unless browsing is ended, and a dataset with no mountpoint is not a scope ([devices 0009](../devices/decisions/0009-dataset-properties.md)).
- **Snapshot view**: by snapshot name. In the whole pool, across all its datasets; in a dataset scope, from that dataset's own snapshots. A dataset without the name shows "Not in this snapshot" and the datasets below it that hold it.
- **Encryption**: pools with encrypted datasets are locked and not browsable.
- **Not in v1**: folder download, preview, restore, comparing a snapshot with the live state, a file's history.

## Terms

- **Live view**: the files as they are now on the pool.
- **Snapshot view**: the files as they were when a snapshot was taken.
- **Browse session**: a lease on a pool, one per pool, that lasts until 10 minutes after the last browse request.
- **Dataset scope**: browsing one dataset from its mountpoint, with its own snapshots in the View menu.
- **Whole pool**: browsing from the root dataset, with every snapshot name on the pool in the View menu.
