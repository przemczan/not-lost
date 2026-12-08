# 0003: Protecting and removing snapshots

A snapshot is protected with a ZFS hold. Any unprotected `notlost-` snapshot can be removed by hand, several at once, after a dry-run confirmation that is written to the audit log.

> Amended by [0005](0005-snapshots-per-dataset.md): protect, unprotect and remove act on `dataset@name` targets, the whole disk's or one dataset's, with no `-r`; Other snapshots can be acted on after a confirmation, so the `not-notlost` refusal goes.

> Superseded in part by [0006](0006-snapshots-on-a-pool.md): where this says "disk" for what holds snapshots, a retention policy, a queue or a scope, read **pool**; the disk's policy is the pool's, and the whole-disk scope is the whole-pool scope.

## Context

A hold is a tag stored in the pool that makes `zfs destroy` fail, and it survives export and import ([zfs snapshots](../research/zfs-snapshots.md)). Destroy is irreversible and the audit log records destructive actions ([platform 0002](../../platform/decisions/0002-secrets-and-audit-log.md)).

## Options weighed

- Protection: a ZFS hold; no protection; a flag in the database.
- Removal: any unprotected `notlost-` snapshot, several at once; also foreign snapshots; one at a time.

## Decision

- "Protect" sets a hold tagged `notlost`; "Unprotect" releases it. _Amended by [0005](0005-snapshots-per-dataset.md):_ `zfs hold notlost <dataset>@<name>` and `zfs release notlost <dataset>@<name>`, one per dataset, never `-r`. The pruner skips held snapshots. A held snapshot cannot be removed until it is unprotected. The snapshot list shows the protection by reading `userrefs`.
- Manual and automatic snapshots can be protected and unprotected. _Amended by [0005](0005-snapshots-per-dataset.md):_ Other snapshots too, after a confirmation.
- The user can select any number of unprotected snapshots of one disk and remove them. The confirmation shows the dry-run list and the space freed from `zfs destroy -nvp`. The removal runs one command per snapshot in sequence, never `-R`, so each failure keeps ZFS's own message. This amends the single combined destroy. _Amended by [0005](0005-snapshots-per-dataset.md):_ each command is `zfs destroy <dataset>@<name>`, never `-r`, over the scope's targets.
- The dry run runs per snapshot, so a clone refuses only that snapshot, then once combined over the ones that passed. Its `reclaim` is the space freed shown, since adding up the per-snapshot figures misses blocks neighbouring snapshots share ([helper-spec](../../platform/helper-spec.md)). _Amended by [0005](0005-snapshots-per-dataset.md):_ the combined dry run is `zfs destroy -nvp <dataset>@a,b,c`, one per dataset, summed.
- The server refuses, before any `zfs` call and again when removing: `not-found`, `protected` (any hold, of any tag) and `being-viewed`. The dry run's own refusal, such as a clone, is `zfs-refused` with ZFS's message. _Amended by [0005](0005-snapshots-per-dataset.md):_ the `not-notlost` refusal goes; a request touching an Other snapshot needs `confirmOther`.
- Browse tells the Snapshots module which snapshots are open through `registerViewedProvider`, internal and on no route. The check is best effort: if a browse session opens between the check and the destroy, ZFS answers busy, and that shows as that snapshot's failure in ZFS's words. There is no extra locking.
- A snapshot with a clone is refused with ZFS's message. A snapshot being viewed in browse is refused until its session ends ([browse 0002](../../browse/decisions/0002-waking-leases-and-open-streams.md)). "Being viewed" means listed or downloaded from in the disk's open browse session. _Amended by [0005](0005-snapshots-per-dataset.md):_ it is tracked per `dataset@name`.
- Each removal, protect and unprotect request is written to the audit log as one entry (`snapshot-remove`, `snapshot-protect`, `snapshot-unprotect`): who, which snapshots, when, and the result of each. _Amended by [0005](0005-snapshots-per-dataset.md):_ each entry names every `dataset@name`, and Other snapshots have these actions too.

## Consequences

- A pruner or helper bug cannot destroy a held snapshot, because ZFS refuses it.
- Hold and release are new allow-listed helper operations.
- A snapshot held by someone else's tag shows as protected but the app cannot release a tag it does not own, and says so.
