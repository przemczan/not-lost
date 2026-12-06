# Snapshots

Listing, creating, removing and retaining ZFS snapshots on the USB disks. Read it for the domain's decisions and open questions.

## Links

- [Spec](spec.md)
- [Research: nas-sync](research/nas-sync.md)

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
