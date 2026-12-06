# Devices spec

What NotLost v1 does with USB backup disks. Read it for the agreed scope and behaviour; open points are in the [README](README.md). The UI calls a device a **disk**.

## v1 scope

- Add a disk by picking it from the USB disks the host sees ([0001](decisions/0001-adding-and-recognising-disks.md)).
- Wake a disk (bind, wait until its pool is importable, import) and sleep it (unmount, export, unbind) around its queue of runs ([0002](decisions/0002-wake-readiness-and-sleep.md)).
- Import a pool held by another system only by a confirmed action ([0003](decisions/0003-pool-import.md)).

## Behaviour

- **Recognition**: a disk is found by `vendor:product:serial` at every wake. With no serial: vendor, product and last known port, then the pool GUID is checked; with several candidates the user confirms.
- **Pools**: several disks; one pool per disk, with any number of datasets.
- **Readiness**: poll every 2 s, up to 90 s, then fail with "disk not ready".
- **Sleep**: a disk setting, on by default, sleeps it when the queue is empty; a manual run can keep it awake.
- **Overlap**: one operation queue per disk. Runs and browse sessions hold leases (browse ends 10 minutes after the last request); a disk sleeps only with no lease ([0004](decisions/0004-operation-queue-and-leases.md)).

## Terms

- **Disk**: a USB backup disk the app manages.
- **Pool**: the ZFS pool on a disk.
- **Wake / Sleep**: power the disk up and import its pool, or export the pool and power it down.
- **Lease**: a hold on a disk by a run or a browse session, which keeps it awake.
