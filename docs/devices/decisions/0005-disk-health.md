# 0005: Disk health

The server reads each disk's SMART data through the helper while the disk is awake, keeps the latest report, and derives one overall status from it: Healthy, Check soon, Replace soon or Unknown.

> Superseded in part by [0007](0007-waking-leases-and-degraded-pools.md): a read runs through the disk's own queue while at least one of its pools is imported; Health stays per disk.

## Context

A backup disk that is wearing out fails quietly: the user finds out when a restore fails. The disks are USB disks that sleep most of the day ([0002](0002-wake-readiness-and-sleep.md)), and some USB adapters don't pass SMART commands through to the disk.

## Options weighed

- When to read: on a schedule that wakes the disk; only after a wake and while awake; only on demand from the UI.
- Where the status is decided: the helper, the server, or the web app.
- What to keep: every read as a history, or the latest report only.

## Decision

- The helper's `disk.readHealth` takes a bus ID, finds the disk's block device itself and runs `smartctl --json -x`, first with `-d sat`, then letting smartctl choose the device type when the SAT pass-through is refused ([helper spec](../../platform/helper-spec.md)).
- The server reads a disk after every successful wake and, while it stays awake, again once the last read is an hour old. Each read runs through the disk's operation queue behind whatever runs there ([0004](0004-operation-queue-and-leases.md)) and only while the pool is imported, so it never wakes a disk and never races a sleep. The wake reports the disk awake first and never waits for the read.
- A read that fails, or a disk whose adapter gives no SMART data, is saved as Unknown with the reason in plain words. It never fails the wake or sets a disk problem.
- Only the latest report is kept, with when it was read, so Health shows while the disk sleeps. The status and its reasons are derived from the report each time the state is built, so a changed rule applies to reports already saved.
- The status, worst first:
  - **Replace soon**: the disk's own overall check says it failed, an attribute is at or below its threshold now, or an NVMe disk sets its critical warning. Each of these is the disk saying it expects to fail.
  - **Check soon**: reallocated, pending or offline-uncorrectable sectors above 0, the last self-test failed, the disk at 55 °C or more, or an NVMe disk at 90 % or more of its rated life. These are early signs of wear or of a setup that wears the disk faster; a growing count is what matters.
  - **Healthy**: none of the above.
  - **Unknown**: never read, or the read gave no SMART data.
- Cable/connection (CRC) errors are shown but don't change the status: they point at the cable or the adapter, not the disk.

## Consequences

- Health is at most an hour old while a disk is awake, and as old as the last wake while it sleeps; the UI says when it was read.
- A disk that spun itself down while its pool stays imported is spun up by the hourly read.
- A disk behind an adapter without SMART pass-through always shows Unknown, with that reason.
- There is no history yet: a growing sector count is seen only by comparing reads by eye.
