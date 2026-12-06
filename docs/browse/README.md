# Browse

Browsing files on a USB disk, live and inside a snapshot. Read it for the domain's decisions and open questions. The reference tool `nas-sync` has no file browsing, so there is no nas-sync note.

## Links

- [Spec](spec.md)
- [Research: reading files](research/reading-files.md): live and `.zfs/snapshot` access, preconditions, sync and export interaction, large directories and safe downloads.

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
8. Are the disks' datasets encrypted, so a key must be loaded before browsing? (no Task)
9. What does a browse request do when the pool is not imported or the disk is asleep: wake it, import it, or refuse? (Grilling: snapshot management and browsing behaviour)
10. What happens to open browse streams when a pool export or a sync starts: refuse new reads, drain, or abort? (Grilling: snapshot management and browsing behaviour)
11. Are symlinks shown only, followed inside the dataset, or never followed? What about special files and non-UTF-8 names? (Grilling: snapshot management and browsing behaviour)
12. Is folder download (archive on the fly) in v1, given it keeps the disk busy and files open? (Grilling: snapshot management and browsing behaviour)
13. Does the backend run as root, so it can read every file in a snapshot? (no Task; see platform)
