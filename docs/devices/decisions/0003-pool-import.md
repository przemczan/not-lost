# 0003: Pool import

The pool is imported without force. If another system holds it, the run fails, and the user can import it anyway with one confirmed, audit-logged action.

## Context

`nas-sync` always runs `zpool import -f`, which overrides the "pool in use by another system" guard ([research](../research/nas-sync.md)). Forcing can corrupt a pool that is really imported elsewhere. The audit log is in [platform 0002](../../platform/decisions/0002-secrets-and-audit-log.md).

## Options weighed

- Never automatic, with a confirmed manual "Import anyway"; always force; a per-disk "always force" setting.

## Decision

- Import is a normal `zpool import` of the disk's pool, checked against its GUID ([0001](0001-adding-and-recognising-disks.md)).
- If ZFS reports the pool in use by another system, the wake fails with that message and the runs fail with it.
- The disk shows "Import anyway". It asks for confirmation, writes an audit-log entry, and imports with force once. Later scheduled runs then work without it.

## Consequences

- A disk moved between hosts, or left after an unclean shutdown, fails until the user confirms once.
- The helper has a separate allow-listed operation for forced import.
