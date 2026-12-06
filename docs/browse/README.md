# Browse

Browsing files on a USB disk, live and inside a snapshot. Read it for the domain's decisions and open questions. The reference tool `nas-sync` has no file browsing, so there is no research note.

## Links

- [Spec](spec.md)

## Decisions

None yet.

## Open questions

Each question names the decision Task expected to settle it, or "no Task".

1. How does the backend read a snapshot's files: the hidden `.zfs/snapshot` directory, a mount or a clone? (Research: ZFS snapshots and browsing)
2. Does browsing need the pool imported and datasets mounted, and does it wake a sleeping disk? (Research: ZFS snapshots and browsing)
3. Is browsing read-only? Can the user download files or folders? (Grilling: snapshot management and browsing behaviour)
4. Is a file's history across snapshots in v1? (Grilling: snapshot management and browsing behaviour)
5. How are large folders, symlinks and unreadable files handled? (no Task)
6. What does the browser screen look like, and how does the user switch between live and snapshot view? (Prototype: screen design)
7. Is file preview in v1? (no Task)
