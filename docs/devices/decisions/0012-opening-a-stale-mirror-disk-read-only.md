# 0012: Opening a stale mirror disk read-only

A Mirror Pool whose only present Disk is the stale one (`stale-mirror-disk`) can be opened read-only from the Pool page. NotLost imports it with `zpool import -o readonly=on`, so the user can browse and download what the older copy holds, and nothing writes to the pool. It stays open until it is exported, and the next normal wake still refuses with `stale-mirror-disk`. Decided for the Manage disk Initiative on 8 December 2026.

It settles what [0007](0007-waking-leases-and-degraded-pools.md) left open: releasing a stale Disk by hand. It follows [0003](0003-pool-import.md) (a read-only import is never forced) and [platform 0016](../../platform/decisions/0016-guards-for-destructive-operations.md) (the helper checks every write). The screen is in [screens.md](../../design/screens.md#pool--overview).

## Context

[0007](0007-waking-leases-and-degraded-pools.md) refuses to import a Mirror Disk that missed changes while the other Disk is away, because importing it alone would show old data and writing to it would split the Mirror into two histories. The user can be left with only that Disk: the other one is broken or lost. The older copy still holds files worth reading, and refusing forever gives no way to get them.

ZFS can import a pool read-only. Nothing is written to it, not even its labels, so the Mirror stays as it was and the other Disk can still be resilvered from the up-to-date side when it comes back.

## Options considered

- Releasing the stale Disk: import it normally with force; import it read-only; split the Mirror and keep the old copy as a new Pool. Read-only, because it is the only choice that cannot change the data on the Disk. Splitting is out of scope.
- Where the "is it read-only" fact lives: a column on the Pool; the host. The host, as `readonly` from `zpool list` on each presence pass, so a restart or an import done outside NotLost can't leave the database wrong.
- When the other Disk appears while the Pool is open: close the Pool and wake it at once; leave it open and say so. Left open, because someone may be browsing or downloading.
- Writes while read-only: let each feature fail on the host's message; refuse them all up front. Refused up front with one code, so every screen can say why, and the helper refuses them again as a second line of defence.

## Decision

### When it is offered

All of these hold:

- the Pool has the problem `stale-mirror-disk`;
- it isn't imported, and is a Mirror;
- the member present is the one with `missing_since`;
- the other member's Disk isn't found;
- the Pool isn't held by another system.

A read-only import is never forced. If ZFS says another system holds the pool, the open fails with `pool-in-use-elsewhere` and **Import anyway** stays the separate, confirmed action of [0003](0003-pool-import.md).

### What it does

- The helper runs `zpool import -o readonly=on [-d <dir>]… <guid>`, never `-f`.
- Mounting the datasets writes nothing on a read-only pool.
- No `missing_since` and no `pool-degraded` is set, and `stale-mirror-disk` stays on the Pool. The Pool is not degraded and not healed: it is an old copy being read.
- It takes the `hand` lease, as a wake does.

### The host is the truth

`readonly` comes from `zpool list` on each presence pass. There is no column for it. A server restart finds the Pool imported read-only and gives it a `restart` lease, as for any imported Pool ([0007](0007-waking-leases-and-degraded-pools.md)).

### How long it stays open

- It holds a `hand` lease, and browsing adds `browse` leases ([0004](0004-operation-queue-and-leases.md)).
- It closes when its leases end and it sleeps by itself, on **Sleep pool** or **Export pool**, or when the Disk is unplugged.
- Export keeps `stale-mirror-disk`: the Pool is still the stale copy.

### Refused while read-only

Refused with the reason `read-only`, `409`, before any host command:

- wake, and Import anyway;
- runs: they fail with the Pool's message;
- taking, removing, protecting and unprotecting snapshots, and pruning;
- scrub;
- Dataset and Zvol changes, and setting their properties;
- Add a mirror disk, Replace and Destroy pool.

Still allowed: browsing, downloading, listing, reading Dataset and Zvol properties, the retention preview, and editing retention, which is in the database only.

### When the other Disk appears

Nothing happens by itself, since someone may be browsing. The Pool page says the other Disk is here, with **Close and wake**. It exports the Pool, asking first if someone is browsing, and then runs the normal Wake pool, which imports the Pool whole and resilvers it ([0007](0007-waking-leases-and-degraded-pools.md)). A Disk-level **Wake** skips a Pool that is open read-only.

### The helper

`pool.importReadOnly {guid}` checks, under the `pool:<guid>` lock:

- the pool is importable, not a system pool, and its GUID is a stored Pool's;
- the layout is `mirror`, with exactly one member listed, and it is a stored one;
- the vdev GUID of the other stored member is in `absentMembers`;
- the pool isn't held elsewhere (`PoolInUseElsewhere`).

It doesn't check `missing_since`: that is server state, and a read-only import can't harm data.

As a second line of defence every helper operation that writes to a pool refuses a read-only pool with `NotAllowed`, reason `pool-read-only`. They are `pool.scrub`, `zfs.snapshot`, `zfs.hold`, `zfs.release`, `zfs.destroySnapshots` (not a dry run), `rsync.start` for its destination, `pool.destroy`, `pool.attachMirrorDisk`, `pool.replaceMirrorDisk`, `dataset.create`, `dataset.rename`, `dataset.destroy`, `dataset.setProperties`, the `zvol.*` operations, and `confirmation.issue` through its target checks.

### Audit

`pool-open-read-only` ("Open stale disk read-only") is written on success and on failure, once the helper was called. It records the Pool, its GUID, the stale and the missing Disks and `missing_since`, and on failure the host's message. A refusal before the helper call writes none.

### API

`POST /api/pools/:poolId/open-read-only {confirmed: true}`:

- `202`, and the open runs in the background, as Import anyway does: a failure after the helper call, such as `pool-in-use-elsewhere`, shows as the Pool's problem;
- `404 not-found`;
- `409` `not-applicable` or `run-active`.

`PoolSummary.readOnly` is `{ otherDiskFound: boolean }`, or null when the Pool isn't open read-only.

### Host

- `FileSystemPort.importPool(guid, options?: { force: true } | { readOnly: true })`. The two can't be combined.
- `ImportedPool.readOnly` comes from `zpool list -o …,readonly`.
- A ZFS failure whose message says "pool is read-only" gets the reason `read-only`.

## Consequences

- A stale Disk is no longer a dead end: its files can be read and downloaded, and the user chooses when to give it up.
- The Mirror's histories can't split, since nothing is written and the next normal wake still refuses.
- Runs to this Pool fail while it is open read-only, and say why. Wake the other Disk, or close the Pool, to use it again.
- A Pool left open read-only keeps its Disk awake while it is leased, as any open Pool does.

## Out of scope

- Opening other Pools read-only.
- Forcing a read-only import.
- Keeping the stale copy as it is, or splitting the Mirror.
