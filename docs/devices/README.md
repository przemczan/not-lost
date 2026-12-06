# Devices

USB disk power, identity, and ZFS pool import and export. Read it for the domain's decisions and open questions.

## Links

- [Spec](spec.md)
- [Research: nas-sync](research/nas-sync.md)

## Decisions

None yet.

## Open questions

Each question names the decision Task expected to settle it, or "no Task".

1. How does the app write to sysfs and run `zpool` and `zfs` without the whole app running as root? (Grilling: runtime and root access)
2. How is a disk recognised after its bus id changes: fingerprint only, and what when the disk has no serial? (no Task)
3. Is more than one device, or more than one pool per device, in v1? (no Task)
4. How does the app know the disk is ready after bind, instead of a fixed wait? (no Task)
5. Is the pool imported with force (`-f`) as in nas-sync, and what if another system holds it? (no Task)
6. Can a user wake and sleep a device by hand, or only around runs? What screens does it get? (Prototype: screen design)
7. What happens when a wake, sleep, run or browse overlaps another use of the same device? (no Task)
8. Where are devices stored (config file, database)? (Grilling: architecture and stack)
