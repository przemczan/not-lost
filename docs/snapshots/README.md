# Snapshots

Listing, creating, removing and retaining ZFS snapshots on the USB disks. Read it for the domain's decisions and open questions.

## Links

- [Spec](spec.md)
- [Research: nas-sync](research/nas-sync.md): how the reference tool creates, lists and removes snapshots.
- [Research: ZFS snapshots](research/zfs-snapshots.md): create, list, destroy and hold with `zfs`, JSON output and version needs.
- [Research: sanoid](research/sanoid.md): how sanoid creates, prunes and is configured, and what an app owning the policy involves.

## Decisions

- [0001: Engine, creation and naming](decisions/0001-engine-creation-and-naming.md): the app uses `zfs` itself, no sanoid; a snapshot after each successful run and on request; `notlost-` names.
- [0002: Retention and pruning](decisions/0002-retention-and-pruning.md): per-disk counts of days, weeks and months; pruning by the app after each automatic snapshot.
- [0003: Protecting and removing snapshots](decisions/0003-protection-and-removal.md): protection by ZFS hold; removal by hand with a dry-run confirmation.
- [0004: Scope, versions and failures](decisions/0004-scope-versions-and-failures.md): no rollback or clone; OpenZFS 2.1 and later, text output; failures warn on the run.

## Open questions

Each question names the decision Task expected to settle it, or says it is deferred.

1. What does the app show per snapshot (creation time, space used), and is `used` shown as is, given it changes when neighbouring snapshots are destroyed? (Prototype: screen design)
2. Deferred: scheduled snapshots independent of runs (later Task, see [0001](decisions/0001-engine-creation-and-naming.md)).
3. Deferred: rollback and clone (later Task, see [0004](decisions/0004-scope-versions-and-failures.md)).
