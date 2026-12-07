# 0001: Engine, creation and naming

The app creates and prunes snapshots itself with `zfs`, through the root helper. sanoid is not used. A snapshot is taken after each successful run and on request, recursively on the disk's pool, with a `notlost-` name.

## Context

`nas-sync` only calls `sanoid --cron`, which works on the whole host, always reports success and cannot be told about the app's policy ([research](../research/nas-sync.md), [sanoid](../research/sanoid.md)). The helper's allow-list already holds `zfs snapshot` and `zfs destroy` ([platform 0003](../../platform/decisions/0003-runtime-and-root-access.md)).

## Options weighed

- Engine: the app with `zfs`; the app edits a sanoid config and calls sanoid; the app creates and sanoid prunes.
- Creation: after each successful run; on a per-disk schedule; both; manual only.
- Names: `notlost-auto-` and `notlost-manual-` prefixes; the same with a dataset choice; sanoid's `autosnap_` names.

## Decision

- The app creates and prunes snapshots with `zfs` through the helper. sanoid is not used and not checked on the host.
- After each successful run of a job, the app takes an automatic snapshot of the disk's pool, as part of that run's lease, before the disk may sleep. A dry run, a failed run and a cancelled run take none.
- The user can take a manual snapshot of a disk at any time, with an optional label. The disk must be awake.
- Both use `zfs snapshot -r <pool>@<name>`, so every dataset of the pool gets the same-named snapshot atomically.
- Names are `notlost-auto-<YYYYMMDDTHHMMSSZ>` and `notlost-manual-<YYYYMMDDTHHMMSSZ>`, in UTC. A manual label is stored in the user property `notlost:label` set at creation (`-o`), not in the name.
- A snapshot's kind comes from its exact name: `^notlost-auto-\d{8}T\d{6}Z$` is Automatic, `^notlost-manual-\d{8}T\d{6}Z$` Manual, anything else Other, a near miss such as `notlost-auto-old` included. Other snapshots have no actions.
- The app only prunes and removes snapshots whose name starts with `notlost-`. Other snapshots on the pool are listed but never touched.

## Consequences

- Policy, history and errors live in one place, with the exact `zfs` error per snapshot.
- The helper's `zfs snapshot` operation checks the name pattern and that the pool belongs to a known disk.
- Two runs finishing in the same second on one disk cannot happen (one run at a time per disk), so names do not clash; a clash is reported as an error.
- A pool with old `autosnap_` snapshots keeps them; the user can remove them with `zfs` by hand.
