# 0001: Engine, creation and naming

The app creates and prunes snapshots itself with `zfs`, through the root helper. sanoid is not used. A snapshot is taken after each successful run and on request, with a `notlost-` name.

> Amended by [0005](0005-snapshots-per-dataset.md): snapshots are taken per dataset, on the dataset holding the job's destination and those below it, not on the whole pool; Other snapshots can be protected and removed after a confirmation.

> Superseded in part by [0006](0006-snapshots-on-a-pool.md): where this says "disk" for what holds snapshots, a retention policy, a queue or a scope, read **pool**; the disk's policy is the pool's, and the whole-disk scope is the whole-pool scope.

> Amended by [0007](0007-automatic-snapshots-per-job.md): a job can turn automatic snapshots off; its runs then take no snapshot and prune nothing.

## Context

`nas-sync` only calls `sanoid --cron`, which works on the whole host, always reports success and cannot be told about the app's policy ([research](../research/nas-sync.md), [sanoid](../research/sanoid.md)). The helper's allow-list already holds `zfs snapshot` and `zfs destroy` ([platform 0003](../../platform/decisions/0003-runtime-and-root-access.md)).

## Options weighed

- Engine: the app with `zfs`; the app edits a sanoid config and calls sanoid; the app creates and sanoid prunes.
- Creation: after each successful run; on a per-disk schedule; both; manual only.
- Names: `notlost-auto-` and `notlost-manual-` prefixes; the same with a dataset choice; sanoid's `autosnap_` names.

## Decision

- The app creates and prunes snapshots with `zfs` through the helper. sanoid is not used and not checked on the host.
- After each successful run of a job, the app takes an automatic snapshot, as part of that run's lease, before the disk may sleep. A dry run, a failed run and a cancelled run take none. _Amended by [0005](0005-snapshots-per-dataset.md):_ it is taken on the dataset holding the job's destination and those below it, not on the pool.
- The user can take a manual snapshot at any time, with an optional label. The disk must be awake. _Amended by [0005](0005-snapshots-per-dataset.md):_ on a dataset the user picks.
- Both use `zfs snapshot -r`, so the datasets covered get the same-named snapshot atomically. _Amended by [0005](0005-snapshots-per-dataset.md):_ `zfs snapshot -r <dataset>@<name>` on one dataset, not `<pool>@<name>`.
- Names are `notlost-auto-<YYYYMMDDTHHMMSSZ>` and `notlost-manual-<YYYYMMDDTHHMMSSZ>`, in UTC. A manual label is stored in the user property `notlost:label` set at creation (`-o`), not in the name.
- A snapshot's kind comes from its exact name: `^notlost-auto-\d{8}T\d{6}Z$` is Automatic, `^notlost-manual-\d{8}T\d{6}Z$` Manual, anything else Other, a near miss such as `notlost-auto-old` included.
- The app only prunes snapshots named `notlost-auto-`. _Amended by [0005](0005-snapshots-per-dataset.md):_ the user may also protect, unprotect and remove Other snapshots after a confirmation that says they weren't made by NotLost; retention still never prunes them.

## Consequences

- Policy, history and errors live in one place, with the exact `zfs` error per snapshot.
- The helper's `zfs snapshot` operation checks the name pattern and that the dataset belongs to a known disk's pool.
- Two runs finishing in the same second on one disk cannot happen (one run at a time per disk), so names do not clash; a clash is reported as an error.
- A pool with old `autosnap_` snapshots keeps them; the user can browse, protect and remove them from NotLost ([0005](0005-snapshots-per-dataset.md)).
