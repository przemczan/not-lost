# 0013: Removing a disk

A Disk NotLost has added can be removed from Disk › Settings, after a confirmation dialog and with an audit entry. Its Pools that live only on it go from NotLost, and stay on the disk, exported. A Mirror whose other side is on another added Disk stays, degraded. Decided for the Manage disk Initiative on 8 December 2026.

It builds on the rules of [0011](0011-destroying-a-pool.md): a refused request writes no audit entry, sync jobs are never deleted or orphaned, and runs are kept without their Pool. It came from the disk management acceptance on the NAS, which found no way to remove a Disk. The screen is in [screens.md](../../design/screens.md#disk--settings).

## Context

Until now a Disk left NotLost only when its last Pool was destroyed ([0011](0011-destroying-a-pool.md)). A Disk that still holds Pools, or one that is dead or lost, could not be removed. The user could not stop managing a disk without destroying its data, and could not get rid of a disk that no longer comes back.

A Pool has jobs, runs and retention in the database, and a Mirror has a member on each of two Disks. Removing a Disk has to say what happens to each of these, and to a Mirror whose other side stays.

## Options considered

- Sync jobs of a Pool that goes: delete them with it; refuse the remove while any. Refused, as [0011](0011-destroying-a-pool.md): a job is never lost or orphaned by a remove.
- A Mirror with its other side on another added Disk: remove the Pool too; keep it degraded with this side on no Disk. Kept, because the other Disk still has a full copy. It reuses the degraded Mirror and lost-side rules of [0007](0007-waking-leases-and-degraded-pools.md) and the linking of a side on no Disk that Add disk already has ([0006](0006-disks-pools-and-partitions.md)).
- Retention: keep it for when the disk returns; cascade it with the Pool. Cascaded: it is only settings, and the data stays on the disk.
- Confirmation: a typed phrase; a plain dialog. Plain, because no data on the host is destroyed.
- A sleeping or unplugged Disk: require it awake; remove it with no host command. No host command, so a dead disk can go.

## Decision

### Where

- Disk › Settings has a **Remove disk** card with a danger border, below the settings, like the Destroy pool card. **Remove disk…** opens a confirmation dialog, not a typed phrase: no host data is destroyed, so there is no helper `confirmation.issue`.
- The dialog lists the Pools removed and the Mirrors kept. It says the retention of the Pools that go is removed with them, while their data stays on the disk.

### Which Pools go and which stay

- A Pool only on this Disk (a Single, or a Mirror whose other side is on no added Disk) **goes** from NotLost: its row and its retention by cascade. The pool stays on the disk, exported.
- A Mirror whose other side is on another added Disk **stays**, with its jobs and retention. This Disk's member is kept with no Disk (`disk_id` null, already nullable, so no schema change) and `missing_since` set now, or kept if already set. The Pool wakes degraded from the other Disk and says so.
- Adding the disk back links that side again by its vdev GUID (the Add disk rule for a side on no Disk, [0006](0006-disks-pools-and-partitions.md)) and ZFS resilvers it.

### Refusals

Checked in this order, before any host command, and again on the queues. Each is `409`. A refusal writes no audit entry and changes nothing.

1. `has-jobs`: a Pool that goes has sync jobs. The card says "Delete or move the N sync jobs of <pools> first", naming each Pool and linking to its Sync jobs. Jobs are never deleted or orphaned by a remove, the same rule as [0011](0011-destroying-a-pool.md).
2. `run-active`: a queued or running run on any of the Disk's Pools.
3. `scrub-running` or `resilvering`: a scrub or resilver runs on one of its Pools, as Export by hand.
4. `read-only`: a Pool on it is open read-only ([0012](0012-opening-a-stale-mirror-disk-read-only.md)). Close it first.
5. `last-good-side`: a kept Mirror whose other side already has `missing_since`. This Disk holds its only up-to-date side.
6. `side-unknown`: a kept Mirror whose member on this Disk has no vdev GUID yet, a migrated Pool that never woke. Add disk couldn't link it again, so "Wake <pool> once first".
7. `busy`: an Add or Replace a mirror disk flow, which runs a preparation and an addition, holds a Pool on this Disk.

### What happens

- Browse sessions on its Pools end. Their `hand`, `restart` and `browse` leases end, quietly.
- The Disk sleeps as Sleep does: each imported Pool on it is exported, then it spins down and is unbound as its settings say.
- A Disk that is asleep or not plugged in needs no host command, so a dead or lost disk can be removed too. The server needs the helper's last presence pass, else `503 helper-unavailable`.
- A failed spin-down or unbind doesn't stop the remove once the Pools are exported. The audit entry says so.
- A kept Mirror this remove exported leaves its other Disk with nothing imported, so that Disk sleeps as its settings say, as after Sleep.
- Then, in one transaction:
  - the Pools that go are deleted, their retention by cascade;
  - runs are kept with no Pool: `sync_runs.pool_id` is set null, and `pool_name` and `disk_label` stay, as [0011](0011-destroying-a-pool.md);
  - kept Mirrors' members get `disk_id` null and `missing_since`, before the Disk row is deleted (the member foreign key cascades on a Disk delete);
  - the Disk and its Health go.
- `disk.removed` is sent on the disk events stream (`GET /api/disks/events`). Kept Pools send their update.
- If an export fails, nothing in the database changes, and no problem is saved on the Pool either. The error is answered `502 export-failed`.

### Audit

One `disk-remove` entry for every remove that runs, on success or failure. The Disk is the subject. The detail holds its label and fingerprint (`vendor:product:serial`), the Pools removed, the Mirrors kept degraded, and on failure the host's message.

### API

The Disk's detail (`GET /api/disks/:diskId`, and each `disk.state` event) carries `remove {blocked, poolsRemoved, poolsKept, jobCount}`: the first refusal that holds now (null when none), the Pools that go each with its job count, the Mirrors kept each with `sideUnknown` (its member on this Disk has no vdev GUID yet), and the total job count.

`POST /api/disks/:diskId/remove`:

- `200 {poolsRemoved, poolsKept}`, each Pool by id and name;
- `404 not-found`;
- `409` with a reason above;
- `502 export-failed`;
- `503 helper-unavailable`.

### Afterwards

Prepare a disk lists the disk as a normal candidate, no longer `added`. Add disk finds its exported pools and adds it back as a new Disk record: its settings and retention start fresh.

## Consequences

- A Disk can be removed without destroying data.
- A lost or dead disk can be removed.
- A removed disk can be prepared again or added back.
- History keeps its runs.

## Out of scope

- Removing jobs along with the Disk. The remove is refused instead.
- Keeping a removed Disk's settings or retention for when it is added back.
- Detaching a Mirror side to make the Pool Single.
