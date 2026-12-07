# NotLost v1 acceptance on the NAS host

What was checked on the real NAS host for NotLost to replace `nas-sync`, and what came out. Each step follows the procedure its doc gives: [install.md](../install.md), [deployment spec](../deployment-spec.md), [0014](../decisions/0014-host-adapters-and-testing.md), `packages/host/README.md` › "Manual checks on real hardware", [sync 0007](../../sync/decisions/0007-nas-sync-import.md). Findings the docs didn't settle are recorded in the doc each one belongs to; this report links them. It holds no passwords, keys or share credentials.

## Host

| Fact            | Value                                                   |
| --------------- | ------------------------------------------------------- |
| Host            | `pve-nas`, Proxmox VE on Debian GNU/Linux 13.8 (trixie) |
| Kernel          | 7.0.14-30-pve                                           |
| Architecture    | x86_64                                                  |
| systemd         | 257 (257.13-1~deb13u1)                                  |
| ZFS             | zfs-2.4.4-pve1, zfs-kmod-2.4.4-pve1                     |
| OpenSSL         | 3.5.9, upgraded to 3.5.10 by the installer's `apt` step |
| Node            | none before; 24.23.0 from NodeSource                    |
| NotLost listens | 10.1.1.23:8480 (the default route's address)            |
| Data disk       | `sda`, 14.6 TB SATA, `/mnt/nas`                         |

## Results

| Step                     | Date       | Result                                       |
| ------------------------ | ---------- | -------------------------------------------- |
| 1. Preflight             | 2026-12-07 | Passed                                       |
| 2. Signed install        | 2026-12-07 | Passed, after two fixes; see below           |
| 3. Sandbox check         | 2026-12-07 | Passed; wake needed a code fix, see below    |
| 4. Real ZFS tests        | 2026-12-07 | Passed, after a test-harness fix             |
| 5. Manual hardware check | 2026-12-07 | Passed                                       |
| 6. Browse question 3     | 2026-12-07 | Not done: the pool wasn't imported; deferred |
| 7. Import from nas-sync  |            | Deferred by the user                         |
| 8. Real runs             |            | Deferred by the user                         |
| 9. Switch over           |            | Deferred by the user                         |
| 10. Rollback check       |            | Deferred by the user                         |

### 1. Preflight

The host meets install.md › "What you need": Proxmox VE on Debian 13, x86_64, systemd 257, ZFS 2.4.4, OpenSSL 3.5, no Node.

`nas-sync` before the move:

- One crontab line in root's crontab, tagged `# nas-sync-device:usb2`: `0 5 * * 4` (Thursdays at 05:00), `sync-to-usb.sh --yes --device usb2 --snapshot`, logging to `/root/.config/nas-sync/logs/usb2.log`.
- Config at `/root/.config/nas-sync/config.json`, `root:root`, mode 600. `NAS_SYNC_CONFIG` is not set.
- No USB backup disk attached, and no pool imported or importable.

### 2. Signed install

**Passed on the second attempt**, after two code bugs were found and the repository was made public.

**First attempt: the repository was private.** Every unauthenticated download from it answered 404: the release assets behind the one-line installer, and the pinned keys on `raw.githubusercontent.com`. The release itself was sound: v0.1.0 has `install.sh`, `SHA256SUMS`, `SHA256SUMS.sig` and both tarballs with their SBOMs. Meanwhile the user built a tarball on the NAS from tag `v0.1.0` (`a2ac7d7`) with `scripts/release/build-tarball.sh 0.1.0 /root/notlost-build --no-sbom` and installed it with `--listen 10.1.1.23`. The user then made the repository public, and the maintainer checklist in [install.md](../install.md) now says the one-line installer needs that.

**Second attempt: the signed release, verified by hand, then the one-liner.**

- `SHA256SUMS.sig` holds one signature, by key `73b6e64c25e25d92`. The NAS verified it with that key's PEM from the tag (`sha256` `648d2af9…1b0bef`): `Signature Verified Successfully`.
- `sha256sum --check`: `install.sh: OK`. The `install.sh` behind `releases/latest/download` is byte for byte the verified one.
- The hand-built install was removed with `sudo notlost uninstall`, which kept `/etc/notlost`, `/var/lib/notlost` and the `notlost` user.
- `curl -fsSL …/releases/latest/download/install.sh | sudo bash -s -- --version 0.1.0 --listen 10.1.1.23 --yes` printed `SHA256SUMS is signed by a trusted key` and `notlost-0.1.0-linux-x64.tar.gz matches SHA256SUMS`. It kept the master key and `config.env`, installed release 0.1.0, enabled the units, and found `/api/health` answering.
- Both installs found the host tools ZFS 2.4.4, rsync 3.5.0 and `/usr/sbin/mount.cifs`, and created the `notlost` user as UID/GID 997. The first install's `apt` step upgraded OpenSSL to 3.5.10.
- The admin signed in from a LAN browser (10.1.1.101) after both installs.
- `sudo notlost status` exits 0: version 0.1.0, every unit active, health 200, the key present.
- `sudo notlost doctor` finds one problem, `/var/lib/notlost` at 755. That's the first bug below, which `status` itself sets off on 0.1.0.

Measured sandbox exposure (`systemd-analyze security`, systemd 257), the same on both installs, now also in the [deployment spec](../deployment-spec.md#sandbox-the-web-unit-and-the-backup-service):

| Unit                     | Exposure | Installer limit                          |
| ------------------------ | -------- | ---------------------------------------- |
| `notlost.service`        | 1.5      | 2.0                                      |
| `notlost-backup.service` | 1.4      | 2.0                                      |
| `notlost-helper.service` | 4.9      | reported only (root, no mount namespace) |

**`/var/lib/notlost` goes to 755.** After `sudo notlost reset-admin`, and again after `sudo notlost status`, `doctor` reported `/var/lib/notlost has mode 755, not 700`. The installer's own audit had found 700 a moment before. The cause is in `deploy/bin/notlost`: `run_as_service_user` passes the web unit's `StateDirectory=notlost` to `systemd-run` but not its `StateDirectoryMode=0700`. So every transient unit it starts (`reset-admin`, `status`, `backup`, `restore`, `migrate-nas-sync`) resets the directory to systemd's default 0755. Files in it stay private (`UMask=0077`), but any local user can list it, and `doctor` fails until `notlost.service` restarts. Fixed in this Task; see [Code bugs](#code-bugs).

**The helper can't start under the shipped units.** `notlost status` showed `notlost-helper.service activating`, and its journal repeated at every restart (450 restarts by then):

```
notlost-helper failed to start: The helper refuses to serve: it belongs to uid 997.
```

`notlost-helper.socket` creates `/run/notlost/helper.sock` owned by `notlost` (`SocketUser=notlost`, as the spec requires). But the unit never sets `NOTLOST_HELPER_PEER_UID`, so the helper's socket check in `apps/helper/src/frame/socket.ts` expects root and refuses. On 0.1.0 every helper call fails: disks, pools, snapshots, browsing, runs. The installer didn't notice, since its start check asks only `/api/health`; `notlost status` did. Fixed in this Task; see [Code bugs](#code-bugs).

Until a release has the fix, the NAS runs 0.1.0 with a drop-in, `/etc/systemd/system/notlost-helper.service.d/peer-uid.conf`, that sets `NOTLOST_HELPER_PEER_UID=997`. 0.1.0's helper still reads that variable. With it the helper is active and serves `usb.list` and `zpool.listImported`. **Remove the drop-in after upgrading** to the release with the fix: `sudo rm -r /etc/systemd/system/notlost-helper.service.d && sudo systemctl daemon-reload`.

**`reset-admin` and short passwords.** `reset-admin` refused the first passwords typed as shorter than 12 characters, and said so only after both entries. With a longer password it succeeded. At the user's call the minimum is now 6 characters, and the prompt states it and refuses a short password right after the first entry ([0001](../decisions/0001-access-and-sign-in.md), [0005](../decisions/0005-management-command.md)).

### 3. Sandbox check

**Passed.** Every helper path works under the shipped sandbox (0.1.0 with the peer-uid drop-in). The helper's and the web unit's journals have no warnings. The Wake button failed because of a bug in the site, fixed in this Task. A run wakes the disk on its own, without the button, which is how wake was checked on 0.1.0.

The backup disk: a 14.6 TB WDC WUH721816ALE6L4 in a USB enclosure, serial `2KGBDHEV`, holding the pool `external-backup` (id `3032090019527456019`, `ONLINE`, some features not enabled). `nas-sync`'s device id `usb2` is a **root hub**: `nas-sync` unbinds the whole hub, so the disk stays invisible until the hub is bound again. Binding `usb2` by hand (`echo usb2 > /sys/bus/usb/drivers/usb/bind`) showed the disk on port `2-2` (UAS, 5 Gb/s) as `sdb`, and `zpool import` listed the pool.

From the site:

- Add disk and sleep ran. The helper logged `zpool.listImportable`, `usb.unbind` and `usb.status`, each `ok`. Afterwards port `2-2` is unbound and hub `usb2` stays bound, so NotLost unbinds the port, not the hub as `nas-sync` does.
- **Wake failed**: "Couldn't wake the disk" with `Failed to serialize an error. Error: Response doesn't match the schema. Original error: Body cannot be empty when content-type is set to 'application/json'`. The helper got no `usb.bind` request: the server refused the request itself. See [Code bugs](#code-bugs).
- Dry run of a test job (an SMB share on the LAN, destination `notlost-acceptance`, mirror off, no schedule): the first try was refused because the subfolder didn't exist on the share (`rsync.start` `refused`), and the share was unmounted again. After the subfolder was corrected, the run log read: queued by hand, waking the disk, mounting the share, comparing as a dry run, finishing, succeeded. The helper logged `usb.bind`, `zpool.import` (2.3 s), `smb.mount`, `rsync.start` and `smb.unmount`, all `ok`. Port `2-2` was bound again and `external-backup` imported (14.5 TB, 4.25 TB used, ONLINE). The run's log lists no files, only that nothing changes on the disk, so whether the dry run saw the share's files wasn't checked; the real runs of step 8 show that.
- Manual snapshot `acceptance`: `zfs.snapshot` `ok`.
- Browsing the snapshot and downloading a file: `files.list`, `files.stat` and `files.read`, all `ok`.
- Sleep: five `zfs.unmount`, `zpool.export` and `usb.unbind`, all `ok`. Port `2-2` is unbound again and no pool is imported.
- The job's share password went through `secrets.encrypt` in the helper.

### 4. Real ZFS tests

`pnpm test:zfs` from a checkout of `v0.1.0` (`a2ac7d7`) in `/root/not-lost`, as root.

**First run: 10 failed, 2 passed, 1 skipped.** Every test that makes a pool failed with `ENOENT … notlost-test-<id>.img` in `createExportedPool`. This was a bug in the test harness, not in NotLost: `packages/host/test/zfs-real/harness.ts` sized the pool file with `fs.promises.truncate`, which opens the file for update and doesn't create it. The suite had never run on a ZFS host before. The harness now creates the file first; fixed in this Task. No `notlost-test` pool was left behind.

**Second run, with the fixed harness applied to the same checkout: passed**, 12 passed and 1 skipped (13) in 1.9 s, exit 0. No `notlost-test` pool was left behind. The skipped test is the pool held by another system, which one host can't make (see `test/zfs-real/zfs.test.ts`).

### 5. Manual hardware checklist

The checks call the shipped adapters from `@notlost/host/real` (the v0.1.0 build in `/root/not-lost`) directly, one per item of `packages/host/README.md` › "Manual checks on real hardware".

**USB list, bind and unbind: passed**, on port `2-2`, with the disk asleep before and after.

| Item                    | Result                                                                                                                                                                                                                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. List                 | `listDisks` gives one disk, `2-2`: vendor `174c`, product `55aa` (the enclosure's ASMedia bridge), serial `1234567891EC`, model `721816ALE6L4`, 16.0 TB, `sdb`. No root hub, interface or deep port. The serial matches the pool's device id (`usb-WDC_WUH_721816ALE6L4_1234567891EC-0:0`). |
| 2. `status` while bound | `bound`, and `2-2` is in `/sys/bus/usb/drivers/usb/`                                                                                                                                                                                                                                        |
| 3. `unbind`             | ok: `unbound`, and `2-2` is gone from `drivers/usb`. `lsusb -t` shows the port with no driver.                                                                                                                                                                                              |
| 4. `bind`               | ok: `bound`, and `2-2` is back                                                                                                                                                                                                                                                              |
| 5. Absent bus id        | `status("9-9")` is `absent`, and `bind("9-9")` fails with `UsbDeviceAbsent`                                                                                                                                                                                                                 |

The bridge reports serial `1234567891EC`, a placeholder many ASMedia enclosures share, not the drive's own serial (`2KGBDHEV`). So the fingerprint `174c:55aa:1234567891EC` tells this disk apart from other enclosures, but not from a second enclosure of the same kind. With one backup disk on the NAS this doesn't matter.

**CIFS mount and unmount: passed**, against a Samba share on the LAN (`//10.1.1.32/multimedia`), mounted on `/mnt/notlost-check`.

| Item                                        | Result                                                                                                                                 |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Mount with the right credentials         | ok; `isMounted` is `true`; `findmnt` shows `cifs` with `ro,relatime`                                                                   |
| 2. Write under the mount point              | refused, `EROFS`                                                                                                                       |
| 3. Password leaks                           | none in any `/proc/*/cmdline` while mounted, and 0 journal lines since the start hold it. The share server's own logs weren't checked. |
| 4. `unmount`                                | ok; `isMounted` is `false`                                                                                                             |
| 5. Wrong password                           | `authentication-failed` (`mount error(13): Permission denied`), no password in the message                                             |
| 5. Unreachable server (`//192.0.2.1/share`) | `unreachable` (`mount error(115)`), no password in the message                                                                         |
| 6. Mount on a mounted point                 | `already-mounted`                                                                                                                      |

### 6. Browse question 3

**Not answered.** The test needs `external-backup` imported, with a file open in a snapshot view and a download running, while `zpool export` and `zfs destroy` of the snapshot are tried. When the commands ran, the disk was asleep: `zpool export` answered `cannot open 'external-backup': no such pool`, `zpool import external-backup` found no pool (port `2-2` unbound), and the helper had no file of the pool open. Nothing was exported or destroyed. The question stays open in the [browse README](../../browse/README.md) until the user runs it: wake the disk first, then open the snapshot view and start a download.

The site's journal from that window also showed the Wake failure of step 3 again (`FST_ERR_CTP_EMPTY_JSON_BODY`, then the serializer failure), which the fix below answers.

### 7–10. Import, real runs, switch-over, rollback check

**Deferred.** The user stopped the acceptance during step 6, to finish these steps on the NAS on their own. Until then `nas-sync`'s cron line stays in place and keeps running the backups. What to watch when they run:

- **Upgrade first.** The fixes below are not in 0.1.0. Install the release that has them, then remove the peer-uid drop-in (step 2), so wake works from the site.
- **Import** (`sudo notlost migrate-nas-sync /root/.config/nas-sync/config.json`, [sync 0007](../../sync/decisions/0007-nas-sync-import.md)). Bind hub `usb2` first, so the disk is attached. The import matches the disk by the config's `identity` (`vendor:product:serial`), and only when there is none by its bus id. NotLost knows the disk by its port `2-2` and fingerprint `174c:55aa:1234567891EC`, while `nas-sync`'s device id is the root hub `usb2`, so a config without `identity` can't match it. Check that the report maps the job to the disk added in step 3 and doesn't list `usb2` as a disk it couldn't find. The report must show no passwords.
- **Real runs.** Run each imported job once with Run now, and check its history, log, snapshot and retention. Let one scheduled run fire on its own.
- **Switch-over.** `nas-sync`'s cron runs Thursdays at 05:00 and unbinds the whole `usb2` hub. Remove its crontab line and the plaintext passwords from `config.json` as the import report says, before NotLost's first scheduled run, so the two never run on the same night.
- **Rollback check.** `sudo notlost status`, then `sudo notlost backup` and confirm a backup exists.

## Code bugs

Each was fixed in this Task at the user's call, instead of in a Task of its own. The NAS runs 0.1.0, which has none of the fixes; the release after this Task carries them.

- `notlost` command's transient units reset `/var/lib/notlost` to mode 755 (step 2). `StateDirectoryMode=0700` was added to `SANDBOX_PROPERTIES` in `deploy/bin/notlost`, and `deploy/install/test/wrapper.test.ts` expects it.
- The helper refuses to start under the shipped units, "it belongs to uid 997" (step 2). The unit now sets `NOTLOST_HELPER_PEER_USER=notlost`, the socket's `SocketUser`, and the helper resolves its uid at start with `getent passwd` (`apps/helper/src/peer-user.ts`). It replaces `NOTLOST_HELPER_PEER_UID`, since sysusers picks the uid per host. `deploy/install/test/units.test.ts` now checks that the peer user equals the socket's `SocketUser`. See [helper spec](../helper-spec.md).
- Wake, and every write sent without a body, fails with a 500 (step 3). `sendJson` in `apps/web/src/fetch-json.ts` sets `Content-Type: application/json` even when there is no body. Fastify then refuses the empty body (`FST_ERR_CTP_EMPTY_JSON_BODY`), and the route's `answerValidation` passes that error on as it is, which the strict `{code, message}` error schema can't serialize. Now a write declares a JSON body only when it sends one (`apps/web/src/fetch-json.ts`). Every route's error handler answers any other 4xx from Fastify as `{code: "invalid-request", message}` (`apps/server/src/request-error.ts`). `apps/server/src/modules/disks/routes.test.ts` covers wake both without a body and with an empty JSON one. The route tests had always sent `{}` as the body, which hid the bug.
- The real ZFS test harness never created its pool files (step 4). That's a test bug, fixed in `packages/host/test/zfs-real/harness.ts`.
