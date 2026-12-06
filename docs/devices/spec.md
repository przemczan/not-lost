# Devices spec

What NotLost v1 does with USB backup disks. Read it for the agreed scope and terms; open points are in the [README](README.md).

## v1 scope

- The app powers a USB disk on (wake) and off (sleep) around a sync run.
- It imports the disk's ZFS pool before use and exports it before sleep.

## Terms

- **Device**: a USB backup disk the app manages.
- **Pool**: the ZFS pool on a device.
- **Wake / Sleep**: power the device up and import its pool, or export the pool and power it down.
