# Manage disk acceptance on the NAS host

What was checked on the real NAS host for the Manage disk Initiative (Prepare a disk, several Pools per disk, the Pool page, pool upkeep, datasets, properties, zvols, mirrors and Destroy pool), and what came out. It follows the shape of the [v1 acceptance](acceptance-nas.md). Findings the docs didn't settle are recorded in the doc each one belongs to; this report links them. It holds no keys, serials or typed confirmation phrases.

The agent read the host over ssh with a key limited to a forced command, the read-only collector [`scripts/acceptance/disk-management-collect.sh`](../../../scripts/acceptance/disk-management-collect.sh), installed as `/usr/local/sbin/notlost-acceptance-collect`. Every step that changed a disk, and every click, was the user's.

## Host

| Fact           | Value                                                                                                        |
| -------------- | ------------------------------------------------------------------------------------------------------------ |
| Host           | `pve-nas`, Proxmox VE on Debian GNU/Linux 13.8 (trixie)                                                      |
| NotLost        | 1.16.0, upgraded from the v1 install with `sudo notlost upgrade`                                             |
| Kernel         | 7.0.14-30-pve                                                                                                |
| systemd        | 257 (257.13-1~deb13u1)                                                                                       |
| ZFS            | zfs-2.4.4-pve1, zfs-kmod-2.4.4-pve1                                                                          |
| Internal disks | `sda`, 14.6 TB SATA, `/mnt/nas`; the NVMe system disk (LVM). No internal ZFS pool                            |
| Backup disk    | `external-backup`, 16 TB in a USB enclosure on port `2-2`, a Whole disk pool                                 |
| Spare 1        | Kingston DataTraveler 3.0, USB flash drive, 123,983,626,240 bytes, 512/512 sectors, port `1-3` at 480 Mbit/s |
| Spare 2        | none: the user had no second spare                                                                           |

One spare, so its fingerprint can't collide with another's.

## Results

| Area                                 | Date       | Result                                                                       |
| ------------------------------------ | ---------- | ---------------------------------------------------------------------------- |
| 1. Set-up                            | 2026-12-08 | Passed                                                                       |
| 2. Upgrade and migration             | 2026-12-08 | Passed                                                                       |
| 3. Scope and safety                  | 2026-12-08 | Passed                                                                       |
| 4. Real suites                       | 2026-12-08 | Fixed: 4 `test:zfs` failures were bugs 1 and 2; re-run on the next release   |
| 5. Prepare a disk                    | 2026-12-08 | Fixed: bug 4; `zpool labelclear` not seen live, see below                    |
| 6. Several pools per disk, Pool page | 2026-12-08 | Fixed: bug 3                                                                 |
| 7. Pool upkeep                       | 2026-12-08 | Passed; Export by hand not confirmed on its own                              |
| 8. Datasets and properties           | 2026-12-08 | Not done: deferred by the user                                               |
| 9. Zvols                             | 2026-12-08 | Passed for create, rename and destroy; resize not done, deferred by the user |
| 10. Mirrors                          | 2026-12-08 | Not done: one spare disk only                                                |
| 11. Destroy pool                     | 2026-12-08 | Fixed: bug 5; the last Pool of a Disk not destroyed, deferred by the user    |
| 12. Clean-up                         | 2026-12-08 | Not done: deferred by the user; see below                                    |

### 1. Set-up

The collector was installed and ssh with the forced-command key worked. `notlost status` and `notlost doctor` were clean. One spare was plugged in, the Kingston flash drive, first seen as `sdc` and, after a later replug, as `sdb`. It reports 512-byte logical and physical sectors.

### 2. Upgrade and migration

- The NAS was upgraded from the v1 install to 1.16.0. The database backup the upgrade takes was there.
- The Disk "Backup Disk 16TB" kept its id, name and settings, and shows one Pool, `external-backup`, of type Single.
- Its four imported sync jobs (`backups`, `multimedia`, `music`, `pve`) are on that Pool's Sync jobs tab, with their run history from before the upgrade.
- Wake imported the Pool. A Dry run and then Run now of `music` succeeded, and a later run of the same job succeeded too (rsync ok). The Pool was then put to sleep.
- **Wake and `zdb -l`.** `external-backup` was made by `zpool create` on the whole disk (`whole_disk: 1`), so its label is on the disk's first partition. `zdb -l` of the whole device fails on all four labels (exit 2); `zdb -l` of `part1` prints the label. NotLost's read of the label, which tries the disk and then its partitions, filled the member from `part1`.
- **Finding.** `zpool status` of `external-backup` reports "4 data errors", left from before NotLost (its last scrub was 2025-09-14). The user will scrub it.

### 3. Scope and safety

- Prepare a disk offered only USB disks. The host had two: the Kingston, which was offered and could be picked, and the backup disk, already added. The user checked the list against the request: neither `sda` nor the NVMe system disk nor their volumes appeared, and no internal pool exists to appear. The list itself wasn't written down.
- On Wipe, a wrong typed phrase was refused, and nothing was wiped.
- Leaving the page and coming back offered to resume; Back out left the preparation.
- The helper's journal of the whole window never held the typed text.

### 4. Real suites

Run as root in `/root/not-lost` at `v1.16.0`:

| Suite           | Result                                |
| --------------- | ------------------------------------- |
| `pnpm test:zfs` | 4 failed, 109 passed, 2 skipped (115) |
| `test:disk`     | 20 passed, 2 skipped (22)             |

The four failures were two code bugs, both fixed in this change (bugs 1 and 2). The skipped tests are the ones that need a pool held by another system and a stable device path for `zpool labelclear`. `pnpm test:zfs` should be run again on the release that carries the fixes.

### 5. Prepare a disk

- Wipe, then **Several partitions**, then a Single Pool on each, then Add disk as "Acceptance Kingston". The user made three partitions (`accept-a`, `accept-b`, `accept-c`) instead of the two asked for, which checks the same paths.
- On Pools, after choosing Whole disk, there was no way back to Partitions: bug 4.
- Leaving the page on the Add disk step and coming back resumed there.
- **Alignment** (`sgdisk --print`, 512-byte sectors): every partition starts on a 2048-sector (1 MiB) boundary, type `BF01`: partition 1 at sectors 2048–117188607, partition 2 at 117188608–232421375, partition 3 at 232421376–242155486.
- **Under the helper's sandbox.** The journal shows `confirmation.issue` and `disk.wipe`, `disk.writePartitionTable` and three `pool.create`, each ok. So `lsblk`, `wipefs`, `sgdisk` and `udevadm settle` run under the helper unit's hardening. `zpool labelclear` didn't run: the helper clears labels only on `zfs_member` partitions, and the spare had none when it was wiped. The real test of it is skipped too, so it stays unchecked live ([platform README](../README.md#open-questions), open question 1).
- The journal holds the audit entries `disk-wipe` (17:21), `zvol-destroy` twice (17:31) and `pool-destroy` (17:32), each `succeeded`.

### 6. Several pools per disk and the Pool page

- The Disk lists every Pool with its "Partition N".
- Waking one Pool imported only that Pool; the others stayed asleep.
- Every tab of the Pool page (Overview, Datasets, Zvols, Sync jobs, Snapshots, Files, Settings) worked, and the old disk address led to the Pool page.
- The Wake pool button stopped loading as soon as the request returned, long before the Pool was awake: bug 3.

### 7. Pool upkeep

- Start scrub ran (`pool.scrub` ok). On a nearly empty pool, progress showed 100 % at once and the scrub ended within seconds: expected, as there is almost nothing to read.
- Export and Wake pool worked as part of the user's run; Export by hand was not confirmed as a step of its own.
- `zpool status -P -L -p` and `-g -p` of the new pools were recorded as fixtures (`nas-partition-never-scrubbed`).

### 8. Datasets and properties

**Not done.** The user deferred it. In the real `test:zfs` run on 1.16.0 (area 4), dataset create, rename and destroy passed, and so did every property test but the two that bug 1 broke. Those two wait for `test:zfs` to run again on the release that carries the fix.

### 9. Zvols

Two zvols were created, one renamed, and both destroyed after the typed confirmation, each ok in the helper's journal. Resize was not done: deferred by the user; `test:zfs` covers grow and shrink.

### 10. Mirrors

**Not done.** It needs two spares of similar size, and there was one. `test:zfs` covers attach and replace on file-backed pools, where the replace tests found bug 2.

### 11. Destroy pool

- Destroy pool of `accept-a` succeeded after the typed confirmation. ZFS leaves its partition's label in the destroyed state (`state: 2`).
- After Wake pool from the Pool's header, the Destroy pool card still said to wake the pool: bug 5.
- Destroying a Disk's last Pool, so the Disk is forgotten and Prepare offers it again, was not done: deferred by the user.

### 12. Clean-up

**Not done**, deferred by the user. Left on the NAS:

- The Kingston, as the Disk "Acceptance Kingston", still holds `accept-b` and `accept-c`. Destroy both Pools (the Disk is then forgotten), or wipe it through Prepare a disk, or keep it.
- The collector at `/usr/local/sbin/notlost-acceptance-collect` and the Office key's line in root's `authorized_keys`. Remove both once nothing else is checked.
- No `notlost-test-*` pools were left after the suites: `zpool list` shows only `accept-b` and `accept-c` besides the sleeping `external-backup`. `external-backup` was never touched beyond wake, sleep and its job runs.

## `zdb -l` behaviour

| Device                               | What `zdb -l` answers                                                                |
| ------------------------------------ | ------------------------------------------------------------------------------------ |
| Whole disk of a Whole disk pool      | "failed to unpack label" on all four labels, exit 2                                  |
| Partition 1 of a Whole disk pool     | the label, `whole_disk: 1`                                                           |
| A partition NotLost made             | the label, `whole_disk: 0`, `path` the `/dev/disk/by-partuuid/…` link                |
| Whole disk with several partitions   | labels 0 and 1 fail; label 2 is the last partition's, with "Bad label cksum", exit 1 |
| A partition whose pool was destroyed | the label, `state: 2`                                                                |

NotLost reads a whole disk and then its partitions, and takes a label only when the exit code is 0 and the pool GUID matches, so the stray label 2 on the whole device is ignored. The outputs are fixtures in `packages/host/test/fixtures/zdb/` (`nas-*`), with the serials zeroed.

## Fixtures recorded

Outputs recorded on the NAS, serials zeroed, added to `packages/host/test/fixtures/` with parser tests in `packages/host/test/parse/`:

- `lsblk/nas-whole-disk-pool.txt`, `lsblk/nas-three-partitions.txt`
- `wipefs/nas-disk-gpt.txt`
- `zdb/nas-whole-disk-pool-partition.txt`, `zdb/nas-partition-single.txt`, `zdb/nas-partitioned-disk-device.txt`, and `zdb/label-none.txt` replaced by the real output
- `zpool-status/nas-data-errors(.g).txt`, `zpool-status/nas-partition-never-scrubbed(.g).txt`

## Code bugs

Each was fixed in this change, with a test. The NAS runs 1.16.0, which has none of them; the next release carries them.

1. **The default compression differs by OpenZFS version** (area 4, two `test:zfs` failures). OpenZFS 2.2 turned compression `on` by default, so a pool's root dataset reads `on` where the code assumed `off`. `defaultCompression(version)` in `packages/host/src/real/parse/zfs.ts` answers it from `zfs version`, and `ZfsFileSystem.getProperties` uses it for a pool's root. Tests: `packages/host/test/parse/zfs.test.ts`, `packages/host/test/argv.test.ts` and the file-system contract, which the real suite runs.
2. **Pool status failed during a replace** (area 4, two `test:zfs` failures): "The devices of pool … changed while its status was read". The `-P` and `-g` trees are read one after the other, and a resilver that ends between them detaches the old leaf. `readStatus` in `packages/host/src/real/zfsFileSystem.ts` now reads both again, up to three times, until they agree. Tests: `packages/host/test/argv.test.ts`; the real suite's replace tests check it live once it runs again.
3. **Wake pool stopped loading at once** (areas 2 and 6). The button followed only the request. `usePoolActions` (`apps/web/src/pools/use-pool-actions.ts`) now keeps `waking` while the member Disk reports waking progress, every Wake pool button uses it, and the Pool Overview shows the wake's progress (`apps/web/src/disks/waking-panel.tsx`). Test: `apps/web/src/pools/pool-overview-page.test.tsx`.
4. **No way back from Pools to Partitions** (area 5). After Whole disk, which writes nothing, Back out only left, and coming back resumed at Pools. Pools now has Back while no pool is created: `POST /api/disk-preparations/:busId/partitions/back` (`Preparations.backToPartitions`, `apps/server/src/modules/disks/preparation.ts`) clears the choice. After several partitions were written, Back goes through the typed wipe, since the table is on the disk. Tests: `apps/server/src/modules/disks/preparation.test.ts`, `apps/web/src/disks/prepare/prepare-page.test.tsx`. Checked by unit tests only; the live check waits for the next release.
5. **The Destroy pool card stayed "Wake the pool…" after a wake** (area 11). A pushed Disk update merged the Pool summary into the Pool detail, but never fetched the server-derived destroy view again. `writeDisk` (`apps/web/src/disks/disk-queries.ts`) now refetches the Pool detail when its state, read-only flag or run leases change. Test: `apps/web/src/disks/use-disk-events.test.tsx`.

## Findings

- **4 data errors on `external-backup`** from before NotLost (area 2), read from `zpool status`. The user will scrub the pool.
- **Helper exposure 5.1** (`systemd-analyze security`, systemd 257, NotLost 1.16.0), up from 4.9 on 0.1.0: the helper now also runs disk preparation. Recorded in the [deployment spec](../deployment-spec.md#sandbox-the-helper-unit).
- **Polling noise.** The helper's journal logs `usb.list` and `pool.listImported` about every 5 s while a page is open.
- **The user's notes, for later Tasks:**
  - The Partitions meter shows only the partitions with a fixed size; the one that takes the rest isn't drawn, so it isn't clear it will be made. Each partition should have its own colour and size on the bar. The design system has no categorical palette yet, so it wasn't fixed here. **Fixed** by the Task "Show a disk's layout": the design system's categorical palette and `DiskLayoutBar` draw every partition, the rest of the disk included, each in its own colour with its size.
  - No way to add a Pool to a Disk already added ([platform README](../README.md#open-questions), open question 2).
  - No way to remove a Disk. **Fixed** by the Task "Remove a Disk": Disk › Settings' Remove disk card ([devices 0013](../../devices/decisions/0013-removing-a-disk.md)).
  - A visual layout of a disk: its partitions and Pools. **Fixed** by the same Task: Disk › Overview's Partitions and pools card draws the `DiskLayoutBar` while the disk is awake.
