# 0003: Protecting and removing snapshots

A snapshot is protected with a ZFS hold. Any unprotected `notlost-` snapshot can be removed by hand, several at once, after a dry-run confirmation that is written to the audit log.

## Context

A hold is a tag stored in the pool that makes `zfs destroy` fail, and it survives export and import ([zfs snapshots](../research/zfs-snapshots.md)). Destroy is irreversible and the audit log records destructive actions ([platform 0002](../../platform/decisions/0002-secrets-and-audit-log.md)).

## Options weighed

- Protection: a ZFS hold; no protection; a flag in the database.
- Removal: any unprotected `notlost-` snapshot, several at once; also foreign snapshots; one at a time.

## Decision

- "Protect" runs `zfs hold -r notlost <pool>@<name>`; "Unprotect" runs `zfs release -r notlost <pool>@<name>`. The pruner skips held snapshots. A held snapshot cannot be removed until it is unprotected. The snapshot list shows the protection by reading `userrefs`.
- Manual and automatic snapshots can be protected and unprotected.
- The user can select any number of unprotected `notlost-` snapshots of one disk and remove them. The confirmation shows the dry-run list and the space freed from `zfs destroy -nvp`. The removal runs `zfs destroy -r <pool>@a,b,c`, never `-R`.
- A snapshot with a clone is refused with ZFS's message. A snapshot being viewed in browse is refused until its session ends ([browse 0002](../../browse/decisions/0002-waking-leases-and-open-streams.md)).
- Each removal, protect and unprotect is written to the audit log: who, which snapshots, when, result. Snapshots without the `notlost-` prefix are listed but have no remove or protect action.

## Consequences

- A pruner or helper bug cannot destroy a held snapshot, because ZFS refuses it.
- Hold and release are new allow-listed helper operations.
- A snapshot held by someone else's tag shows as protected but the app cannot release a tag it does not own, and says so.
