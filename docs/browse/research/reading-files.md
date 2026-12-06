# Reading files on a USB disk's ZFS pool

Facts about reading live files and files inside snapshots through `.zfs/snapshot/<name>`, what the pool and disk must be doing, and how to read directories and serve downloads safely from Node.js. Facts and trade-offs only.

Sources: [zfsconcepts](https://openzfs.github.io/openzfs-docs/man/master/7/zfsconcepts.7.html), [zfsprops](https://openzfs.github.io/openzfs-docs/man/master/7/zfsprops.7.html), [zfs module parameters](https://openzfs.github.io/openzfs-docs/man/master/4/zfs.4.html), [zpool-export](https://openzfs.github.io/openzfs-docs/man/master/8/zpool-export.8.html), [zpool-import](https://openzfs.github.io/openzfs-docs/man/master/8/zpool-import.8.html), [Node.js fs](https://nodejs.org/api/fs.html), [Node.js path](https://nodejs.org/api/path.html).

## Live files

- A dataset's files are readable at its `mountpoint` while the pool is imported and the dataset is mounted (`zfs get mounted,mountpoint`) ([zfsprops: mountpoint, mounted](https://openzfs.github.io/openzfs-docs/man/master/7/zfsprops.7.html)).
- `canmount=off` or `noauto` datasets and `mountpoint=none` have no path to read. `zfs mount <dataset>` mounts one ([zfs-mount](https://openzfs.github.io/openzfs-docs/man/master/8/zfs-mount.8.html)).
- Child datasets are separate mounts nested in the parent's tree. Walking the parent's directory crosses into them; `stat().dev` differs across the boundary.
- Encrypted datasets need their key loaded to mount ([zfs-load-key](https://openzfs.github.io/openzfs-docs/man/master/8/zfs-load-key.8.html)). Whether NotLost's disks are encrypted is an open question.

## Snapshot files: `.zfs/snapshot/<name>`

- A file system's snapshots can be read under `.zfs/snapshot/<snapname>/` in its root, read-only ([zfsconcepts: Snapshots](https://openzfs.github.io/openzfs-docs/man/master/7/zfsconcepts.7.html)).
- Property `snapdir` controls whether `.zfs` is `hidden` (default) or `visible` in the root's listing. OpenZFS 2.3.0 added `disabled`, which makes `.zfs` inaccessible ([zfsprops: snapdir](https://openzfs.github.io/openzfs-docs/man/master/7/zfsprops.7.html), [PR #16587](https://github.com/openzfs/zfs/pull/16587); 2.2.7's man page lists only `hidden` and `visible`).
- `hidden` only hides `.zfs` from the listing of the dataset root; a direct path `…/.zfs/snapshot/<name>` still works, so the backend needs no property change unless the host sets `disabled`.
- Snapshots are "automatically mounted on demand and may be unmounted at regular intervals" ([zfsconcepts](https://openzfs.github.io/openzfs-docs/man/master/7/zfsconcepts.7.html)). The interval is the module parameter `zfs_expire_snapshot`, default 300 seconds ([zfs(4): zfs_expire_snapshot](https://openzfs.github.io/openzfs-docs/man/master/4/zfs.4.html#zfs_expire_snapshot)).
- The first access to a snapshot costs a mount. No primary doc gives its cost; it writes nothing to the pool, unlike a clone, which creates a dataset.
- Snapshot content is read-only. Nothing in a snapshot can be written, so a browse cannot change data there.
- Files in a snapshot keep their owner, group and mode from when the snapshot was taken. Access is checked against the caller's uid; a backend running as root reads everything; a non-root backend reads only what the old mode allows.
- Each snapshot mount has its own `st_dev`. Hard links and inode numbers are only unique within one snapshot.
- With the module parameter `zfs_admin_snapshot=1`, `mkdir`, `rmdir` and `rename` inside `.zfs/snapshot/` create, destroy and rename snapshots. The default is `0` (off) ([zfs(4): zfs_admin_snapshot](https://openzfs.github.io/openzfs-docs/man/master/4/zfs.4.html#zfs_admin_snapshot)). If the host turns it on, a backend that passes user paths to `mkdir`, `rmdir` or `rename` could create or destroy snapshots; a browse-only backend only opens, reads and lists.
- Alternatives: `zfs clone` gives a writable dataset (writes to the pool, blocks destroy of the snapshot, see [zfs-snapshots](../../snapshots/research/zfs-snapshots.md)); `zfs send` streams a whole snapshot and is not a file browse; `zfs diff` lists changes between two snapshots ([zfs-diff](https://openzfs.github.io/openzfs-docs/man/master/8/zfs-diff.8.html)).
- `zfs diff` needs root and walks the datasets; it can show a file's change set between snapshots, which relates to the "file history" question.

## Preconditions

- Pool imported: files, snapshots and `zfs list` all need it. After `zpool export` the disk's data is not visible to the host at all ([zpool-export](https://openzfs.github.io/openzfs-docs/man/master/8/zpool-export.8.html)).
- The disk awake: reading data that is not in the ARC cache reads the disk. A spun-down USB disk blocks the read until it is back, which can take several seconds. Spin-down is done by the disk, the USB bridge or `hdparm`/`udisks`, not by ZFS; ZFS only issues I/O. See `docs/devices/research/nas-sync.md` for how nas-sync powers disks.
- Cached data may answer without waking the disk: ARC holds recently read data and metadata in RAM ([OpenZFS ARC](https://openzfs.github.io/openzfs-docs/Performance%20and%20Tuning/Workload%20Tuning.html)). A listing of a recently read directory can succeed while the disk sleeps, then a file read wakes it. Behaviour depends on cache state and is not predictable.
- ZFS syncs a transaction group at most every `zfs_txg_timeout` seconds (default 5) ([zfs(4): zfs_txg_timeout](https://openzfs.github.io/openzfs-docs/man/master/4/zfs.4.html#zfs_txg_timeout)). Snapshots are read-only, so reading them changes nothing on disk.
- Reading a live file can update its access time, which is a write. With `atime=off` it never does; with the default `relatime=on` it does only when the old access time is earlier than the modify or change time, or more than 24 hours old ([zfsprops: atime, relatime](https://openzfs.github.io/openzfs-docs/man/master/7/zfsprops.7.html)). So a live browse can write to, and keep awake, a disk that is otherwise idle.
- A disk that is not imported has to be imported first, which is a device-domain action (see `docs/devices/`). Browsing a disk the app has not imported has nothing to read.

## Interaction with a running sync

- A sync writes to the live dataset. A concurrent browse of live files sees files in flux: partial files, renamed files, files that vanish between `readdir` and `stat`. The reader must tolerate `ENOENT` per entry.
- A snapshot taken before the sync does not change. Browsing a snapshot during a sync is consistent, but competes for the same disk's I/O, and a USB disk is slow, so both slow down.
- A snapshot taken during a sync captures a consistent point in time of the file system, not of the sync job: it can contain half-copied trees.
- Sync tools that write in place can leave a file readable but incomplete; whether `rsync` uses temp files and rename depends on options (see `docs/sync/research/nas-sync.md`).

## Interaction with pool export

- `zpool export` unmounts all datasets before exporting; `-f` forcefully unmounts them ([zpool-export](https://openzfs.github.io/openzfs-docs/man/master/8/zpool-export.8.html)). An open file or a process's working directory inside a mount makes the normal unmount fail as busy, and with it the export.
- A browse that holds a directory handle or a file stream open therefore blocks a normal export. A Node.js read stream is an open file until it ends or is destroyed.
- What an open descriptor returns after a forced export on Linux is not in the man pages; test on the host before relying on `-f`.
- A browse request needs a check on the pool state first (imported and dataset mounted), and a plan for requests that are in flight when an export is asked: refuse new reads, let the open ones finish or abort them. This is a design decision for the Grilling.
- [zfs-destroy](https://openzfs.github.io/openzfs-docs/man/master/8/zfs-destroy.8.html) does not say what happens to a snapshot whose `.zfs/snapshot/<name>` mount has open files; test on the host.
- USB removal without export leaves the pool suspended or faulted; reads then fail or hang. `failmode` (`wait`, `continue`, `panic`) decides whether I/O blocks ([zpoolprops: failmode](https://openzfs.github.io/openzfs-docs/man/master/7/zpoolprops.7.html)). With the default `wait`, reads block until the device returns, so every browse request needs a timeout.

## Large directories

- `fs.readdir` loads all names into memory before returning. For a directory with millions of entries that is slow and large ([fs.readdir](https://nodejs.org/api/fs.html#fspromisesreaddirpath-options)).
- `fs.opendir` returns a `Dir` that is an async iterable and reads in batches (`bufferSize`, default 32), so memory stays bounded ([fs.opendir](https://nodejs.org/api/fs.html#fspromisesopendirpath-options)). It gives no total count and no sorting; the order is the file system's.
- ZFS returns directory entries in hash order, not sorted. Sorting or paging by name requires reading the whole directory once. A stable page needs a cursor on a sorted copy, or an offset into an unsorted stream that can shift if files change.
- `readdir` with `withFileTypes: true` gets the type from the directory entry, avoiding one `stat` per entry. Size and mtime need `stat`, one metadata read each; on a cold USB disk a directory of thousands of files can take many seconds ([fs.Dirent](https://nodejs.org/api/fs.html#class-fsdirent)).
- No primary doc gives the cost of listing a huge ZFS directory; measure it on the host.
- Entries of `.zfs/snapshot/` itself are one per snapshot; thousands of snapshots make that listing slow. `zfs list -t snapshot` is the cheaper way to list names.

## Serving downloads safely

Path traversal:

- Never join a user path onto a root without checking. `path.resolve(root, userPath)` normalises `..`, then require that the result equals the root or starts with `root + path.sep`. Comparing with `startsWith(root)` alone accepts `/data/disk1-evil` for root `/data/disk1` ([Node.js path.resolve](https://nodejs.org/api/path.html#pathresolvepaths)).
- Reject paths with a NUL byte before they reach `fs`: the system calls end a path at the first NUL, and Node's `fs` throws an invalid-argument error for such a string ([fs file paths](https://nodejs.org/api/fs.html#file-paths), [ERR_INVALID_ARG_VALUE](https://nodejs.org/api/errors.html#err_invalid_arg_value)).
- Let the client send a path relative to the dataset (or a snapshot name plus a relative path) and build the absolute path on the server. The client never sends an absolute path.
- Snapshot names from the client must match the name list from `zfs list`, not be used raw: a name such as `../..` would escape `.zfs/snapshot`.

Symlinks:

- A symlink inside a dataset can point anywhere, including `/etc` or another pool. Opening it follows it. `path.resolve` does not resolve symlinks ([path.resolve](https://nodejs.org/api/path.html#pathresolvepaths)).
- `fs.realpath` resolves them; check the result against the real path of the root. Symlinks inside a snapshot are stored as text and resolved by the current mount namespace, so a link with an absolute target points at the live host, not at the snapshot.
- A check followed by a separate open has a race: the link can change between them, and a sync job can write at any time. Calling `fs.realpath` on the path again after opening has the same race. Ways that check what was actually opened:
  - On Linux, read the link `/proc/self/fd/<fd>` of the opened descriptor, which names the file the descriptor refers to, and compare it with the root's real path ([proc_pid_fd(5)](https://man7.org/linux/man-pages/man5/proc_pid_fd.5.html)).
  - Open with `fs.constants.O_NOFOLLOW`, which fails if the path is a symbolic link ([fs file system flags](https://nodejs.org/api/fs.html#file-system-flags)). It only covers the last component.
- Linux's `openat2` with `RESOLVE_BENEATH` would cover every component ([openat2(2)](https://man7.org/linux/man-pages/man2/openat2.2.html)); the Node.js `fs` docs do not offer it.
- Options per symlink: show it as a link entry and never follow; follow only when the resolved target stays inside the same dataset; resolve it relative to the snapshot.
- Hard links cannot leave the dataset and are not a traversal risk.

Special files and type checks:

- A dataset can hold FIFOs, sockets and device nodes. Opening a FIFO for reading blocks until a writer appears, which would hang a request. Check the type with `lstat` before opening, or `fstat` on the opened descriptor, and serve only regular files (`isFile()`) ([fs.Stats](https://nodejs.org/api/fs.html#class-fsstats)).
- Using `O_NONBLOCK` on open avoids the FIFO hang but the type check is still needed.

Streaming:

- `fs.createReadStream` streams in chunks (default 64 KiB) with back pressure, so memory stays low; `stream.pipeline` ties it to the HTTP response and cleans up on client abort ([createReadStream](https://nodejs.org/api/fs.html#fscreatereadstreampath-options), [stream.pipeline](https://nodejs.org/api/stream.html#streampipelinesource-transforms-destination-callback)).
- Always destroy the stream when the client disconnects: an open stream holds the file open, which blocks pool export and snapshot destroy (see above).
- Range requests (`start`, `end` options) let the browser resume a large download.
- `Content-Disposition: attachment` asks the browser to save the file rather than display it; a name that is not ASCII goes in the `filename*` parameter ([RFC 6266](https://www.rfc-editor.org/rfc/rfc6266)). Together with a fixed `Content-Type` such as `application/octet-stream`, a downloaded file with HTML content does not run in the app's origin.
- File names on ZFS are bytes; they may not be valid UTF-8. `utf8only` is off by default ([zfsprops: utf8only](https://openzfs.github.io/openzfs-docs/man/master/7/zfsprops.7.html)). Node returns names with `encoding: 'buffer'` as raw bytes if the listing must be lossless.
- Downloading a folder means building an archive (zip or tar) on the fly: it holds the disk for the whole time and keeps files open. Size and duration are unbounded unless limited.
- Unreadable files return `EACCES` for a non-root backend and `EIO` for damaged blocks; each needs a per-entry error, not a failed listing.
