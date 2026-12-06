# Snapshots spec

What NotLost v1 does with ZFS snapshots on the USB disks. Read it for the agreed scope and terms; open points are in the [README](README.md).

## v1 scope

- List, create and remove snapshots on a USB disk's pool.
- Manage how long snapshots are kept.

## Terms

- **Snapshot**: a ZFS snapshot of a dataset on a device's pool.
- **Retention**: how long snapshots are kept before they are removed.
