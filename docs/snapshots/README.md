# Snapshots

Listing, creating, removing and retaining ZFS snapshots on the USB disks. Read it for the domain's decisions and open questions.

## Links

- [Spec](spec.md)
- [Research: nas-sync](research/nas-sync.md): how the reference tool creates, lists and removes snapshots.
- [Research: ZFS snapshots](research/zfs-snapshots.md): create, list, destroy and hold with `zfs`, JSON output and version needs.
- [Research: sanoid](research/sanoid.md): how sanoid creates, prunes and is configured, and what an app owning the policy involves.

## Decisions

None yet.

## Open questions

Each question names the decision Task expected to settle it, or "no Task".

1. Which ZFS commands and properties does the app use to list snapshots, and how are holds, clones and recursive snapshots handled? (Research: ZFS snapshots and browsing)
2. Does the app create snapshots itself or keep delegating to `sanoid`? (Research: ZFS snapshots and browsing)
3. How is retention expressed and enforced, and where is the policy stored? (Grilling: snapshot management and browsing behaviour)
4. When are snapshots created: manually, after a run, on a schedule? (Grilling: snapshot management and browsing behaviour)
5. Can a user remove any snapshot, several at once? What confirmation does it need? (Grilling: snapshot management and browsing behaviour)
6. How are snapshots named? (Grilling: snapshot management and browsing behaviour)
7. What does the app show per snapshot (creation time, space used)? (Prototype: screen design)
8. Is rollback or clone in v1? (no Task)
9. Which OpenZFS and sanoid versions does the NAS host run? This decides whether `zfs list -j` and `snapdir=disabled` exist (OpenZFS 2.3.0) and whether sanoid defers pruning during `zfs send`/`receive` (v2.2.0 and older). (Grilling: snapshot management and browsing behaviour)
10. Is a snapshot's `used` shown as is, given it changes when neighbouring snapshots are destroyed? (Prototype: screen design)
11. Can the app write the sanoid config, or run its own prune with `zfs destroy`, and do snapshots the app names itself need to be ignored by sanoid? Sanoid caches the snapshot list for 20 minutes, so it does not see the app's changes at once. (Grilling: snapshot management and browsing behaviour)
12. Does one sanoid config serve the USB pools only, or the whole host? Can a run be limited to one disk? (Grilling: snapshot management and browsing behaviour)
13. Are holds used to protect a snapshot from pruning in v1? (Grilling: snapshot management and browsing behaviour)
14. How are sanoid failures surfaced, given nas-sync always reports success? (Grilling: snapshot management and browsing behaviour)
