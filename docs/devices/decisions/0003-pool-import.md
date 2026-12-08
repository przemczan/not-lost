# 0003: Pool import

The pool is imported without force. If another system holds it, the run fails, and the user can import it anyway with one confirmed, audit-logged action.

> Superseded in part by [0007](0007-waking-leases-and-degraded-pools.md): import and "Import anyway" act on a pool, which may sit on two disks; "pool in use elsewhere" is the pool's problem, not the disk's, and the `hand` lease is on the pool.

## Context

`nas-sync` always runs `zpool import -f`, which overrides the "pool in use by another system" guard ([research](../research/nas-sync.md)). Forcing can corrupt a pool that is really imported elsewhere. The audit log is in [platform 0002](../../platform/decisions/0002-secrets-and-audit-log.md).

## Options weighed

- Never automatic, with a confirmed manual "Import anyway"; always force; a per-disk "always force" setting.

## Decision

- Import is a normal `zpool import` of the disk's pool, checked against its GUID ([0001](0001-adding-and-recognising-disks.md)).
- If ZFS reports the pool in use by another system, the wake fails with that message and the runs fail with it.
- The disk shows "Import anyway". It asks for confirmation, writes an audit-log entry, and imports with force once. Later scheduled runs then work without it.
- Import anyway takes or touches the `hand` lease ([0004](0004-operation-queue-and-leases.md)). It is allowed only while the disk's problem is "pool in use elsewhere", and only with `confirmed: true`.
- A read-only import of a stale Mirror Disk is never forced ([0012](0012-opening-a-stale-mirror-disk-read-only.md)). If another system holds the pool, it fails with the same "pool in use elsewhere" problem.
- The audit entry `pool-import-anyway` is written on success and on failure. It holds the pool name, the GUID and ZFS's message.

## Consequences

- A disk moved between hosts, or left after an unclean shutdown, fails until the user confirms once.
- The helper has a separate allow-listed operation for forced import.
