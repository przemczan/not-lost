# Devices

USB disk power, identity, and ZFS pool import and export. Read it for the domain's decisions and open questions.

## Links

- [Spec](spec.md)
- [Research: nas-sync](research/nas-sync.md)

## Decisions

- [0001: Adding and recognising disks](decisions/0001-adding-and-recognising-disks.md)
- [0002: Wake, readiness and sleep](decisions/0002-wake-readiness-and-sleep.md)
- [0003: Pool import](decisions/0003-pool-import.md)
- [0004: Operation queue and leases](decisions/0004-operation-queue-and-leases.md)

Browse sessions follow [browse 0002](../browse/decisions/0002-waking-leases-and-open-streams.md): browsing never wakes a disk.

Root access for sysfs, `zpool` and `zfs` is decided in [platform 0003](../platform/decisions/0003-runtime-and-root-access.md), and where disks are stored in [platform 0010](../platform/decisions/0010-persistence.md).

## Open questions

Each question names the decision Task expected to settle it, or says it is deferred.

1. Can a user wake and sleep a disk by hand, and what screens does it get? ([0004](decisions/0004-operation-queue-and-leases.md) sets the rules.) (Prototype: screen design)
2. Deferred: more than one pool per disk (later Task, see [0001](decisions/0001-adding-and-recognising-disks.md)).
3. Deferred: where a disk's operation queue and leases are kept, and how they are rebuilt after a server restart while the helper still runs (see [0004](decisions/0004-operation-queue-and-leases.md)).
