# 0001: Adding and recognising disks

A disk is added from a list of USB disks the host sees and is found again by its fingerprint at every wake. A disk with no serial is matched by vendor, product and port and checked by pool GUID. A disk has exactly one pool.

> Superseded in part by [0006](0006-disks-pools-and-partitions.md): a disk may hold several pools, one per partition, and a pool may be mirrored on two disks; Add disk adds every pool it finds and `several-pools` goes; a pool spread over two disks is recognised by its GUID and each member's vdev GUID.

## Context

`nas-sync` identifies a device by bus id, which changes on replug, and uses the fingerprint `vendor:product:serial` only for discovery. A serial may be empty ([research](../research/nas-sync.md)). Host operations go through the root helper ([platform 0003](../../platform/decisions/0003-runtime-and-root-access.md)).

## Options weighed

- Adding: pick from the discovered list; type the bus id and pool by hand; pick and type the pool.
- No serial: match by vendor, product and port, verified by pool GUID; refuse such disks; match by bus id and port only.
- Pools: one per disk; one disk only; several pools per disk.

## Decision

- The app lists the USB disks the host sees, leaving out root hubs, interfaces and nested ports as `nas-sync` does. The user picks one and gives it a label. The app reads vendor, product, serial and port, wakes the disk once, finds its pool and saves the fingerprint, port, pool name and pool GUID.
- At every wake the disk is looked up by fingerprint. The stored bus id is never trusted.
- With no serial, the match is vendor and product plus the last known port, and the pool GUID is checked after import. If more than one candidate fits, the app does nothing and asks the user to confirm which one.
- There may be several disks, and each has exactly one pool with any number of datasets. A disk with more than one pool is refused when added, with a message.
- Presence: the server polls every 5 s with `usb.list` and `zpool.listImported`. It never runs `zpool import` in the background, because that can spin disks up.
- A disk's port is its sysfs bus id, such as `2-1.3`.
- Adding finds the pool through the picked disk's block devices, the only reliable link, as a plugged-in disk is usually already bound. Add disk leaves the disk in the power state it found it in.
- A label is unique (case-insensitive, trimmed) and 1-60 characters.
- Add disk is refused with `no-pool`, `several-pools` or `already-added`.

## Consequences

- Replugging into another port works for disks with a serial; a serial-less disk moved to a port that another identical disk used needs a confirmation.
- Several pools per disk is a later Task if needed.
- The helper validates the bus id and pool against what the host reports ([platform 0003](../../platform/decisions/0003-runtime-and-root-access.md)).
