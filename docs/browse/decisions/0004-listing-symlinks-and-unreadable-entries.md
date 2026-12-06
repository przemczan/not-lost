# 0004: Listing, symlinks and unreadable entries

Directories are read with `opendir`, sorted by name and sent in pages of 500, up to 50,000 entries. Symlinks and special files are shown, never followed or opened. An unreadable entry gets an error badge.

## Context

Node's `fs.readdir` loads all names at once, ZFS returns them unsorted, and a cold USB disk is slow. A symlink can point anywhere, a FIFO blocks an open, and names on ZFS may not be valid UTF-8 ([research](../research/reading-files.md)).

## Options weighed

- Large folders: sorted pages with a cap; no limit.
- Symlinks: show only; follow inside the same dataset.
- Names: show escaped and block download; show lossless bytes.

## Decision

- The helper reads a directory with `opendir` in batches and returns entries with type from the directory entry. The server sorts by name and sends pages of 500. A directory over 50,000 entries shows its first 50,000 entries, unsorted, with a notice.
- Size and modified time come from `lstat` per entry. A listing tolerates entries that vanish between `readdir` and `lstat`, as files change during a sync.
- A symlink is shown as a link entry with its target text and is never followed or downloaded. FIFOs, sockets and device nodes are shown as special files and never opened. A hard link is an ordinary file.
- A name that is not valid UTF-8 is shown with its bytes escaped and cannot be downloaded.
- An entry that cannot be read (`EACCES`, `EIO`) shows an error badge; it never fails the listing.
- A child dataset is shown as a folder in its parent.

## Consequences

- Memory and request time stay bounded, and no path can leave the view.
- A directory past the cap cannot be fully seen in the app.
- Sorting needs a full read of the directory (up to the cap) on each first page.
