# Deployment spec

What the installer lays out and how the units are sandboxed. The decisions behind it are [0003](decisions/0003-runtime-and-root-access.md), [0004](decisions/0004-installer-updates-and-rollback.md), [0006](decisions/0006-layout-backups-and-host-tools.md), [0010](decisions/0010-persistence.md) and [0013](decisions/0013-helper-protocol.md). The user guide is [install.md](install.md). `deploy/install/test` checks the units and `deploy/install.sh` against the tables below.

## Paths, owners and modes

`<version>` is the release, such as `0.1.0`. The installer's `layout_rows` lists the same rows, and its audit checks them after every install. The release folder is root-owned and not writable by anyone else.

| Path                                          | Owner             | Mode    |
| --------------------------------------------- | ----------------- | ------- |
| `/opt/notlost`                                | `root:root`       | 755     |
| `/opt/notlost/<version>`                      | `root:root`       | 755     |
| `/opt/notlost/<version>/server`               | `root:root`       | 755     |
| `/opt/notlost/<version>/helper`               | `root:root`       | 755     |
| `/opt/notlost/<version>/installer`            | `root:root`       | 755     |
| `/opt/notlost/<version>/release-signing-keys` | `root:root`       | 755     |
| `/opt/notlost/current`                        | `root:root`       | symlink |
| `/usr/local/bin/notlost`                      | `root:root`       | 755     |
| `/etc/notlost`                                | `root:notlost`    | 750     |
| `/etc/notlost/config.env`                     | `root:notlost`    | 640     |
| `/etc/notlost/credentials`                    | `root:root`       | 700     |
| `/etc/notlost/credentials/master.key`         | `root:root`       | 600     |
| `/var/lib/notlost`                            | `notlost:notlost` | 700     |
| `/var/lib/notlost/notlost.db`                 | `notlost:notlost` | 600     |
| `/var/lib/notlost/backups`                    | `notlost:notlost` | 700     |
| `/usr/lib/sysusers.d/notlost.conf`            | `root:root`       | 644     |
| `/etc/systemd/system/notlost.service`         | `root:root`       | 644     |
| `/etc/systemd/system/notlost-helper.socket`   | `root:root`       | 644     |
| `/etc/systemd/system/notlost-helper.service`  | `root:root`       | 644     |
| `/etc/systemd/system/notlost-backup.service`  | `root:root`       | 644     |
| `/etc/systemd/system/notlost-backup.timer`    | `root:root`       | 644     |

`notlost.db` appears with the first start. The service user `notlost` is a system user made by `systemd-sysusers` from `deploy/sysusers/notlost.conf` (`u notlost - "NotLost" /var/lib/notlost /usr/sbin/nologin`): its own group, no login shell, no password. `master.key` is one line of base64 of 32 random bytes (`openssl rand -base64 32`), made only when missing and never touched again.

## The release and its tarball

`notlost-<version>-linux-<x64|arm64>.tar.gz` is a pax archive, root-owned and sorted. It unpacks to one folder holding:

- `install.sh`: the installer (`deploy/install.sh`).
- `bootstrap-install.sh`: the one-line installer, which is also published as the release's own `install.sh`.
- `server/`: `pnpm --filter @notlost/server deploy --prod`, with its version set to the release's.
- `helper/`: the built root helper.
- `deploy/`: the units, `sysusers/`, `lib/` (`host-tools.sh`), `bin/notlost` and `keys/nodesource-deb.asc`.
- `release-signing-keys/*.pem`: the public keys the release trusts.
- `docs/install.md`, `VERSION`, `ARCH` and `sbom.cdx.json`.

The installer unpacks it as `/opt/notlost/<version>/` with `server/`, `helper/`, `installer/` (this release's `install.sh`, `deploy/`, `bootstrap-install.sh`, `VERSION` and `ARCH`) and `release-signing-keys/`. `/opt/notlost/current` is a symlink to the release in use. After a successful upgrade only that release and the one before it are kept.

## `config.env`

Written on the first install only, never overwritten. It is read by the web unit and the helper unit (`EnvironmentFile=`).

| Key                       | Value                                                                                                                                                                                  |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NOTLOST_HOST`            | The LAN address to bind ([0001](decisions/0001-access-and-sign-in.md)). `--listen ADDRESS` sets it; by default the address of the default route's interface, asked for unless `--yes`. |
| `NOTLOST_PORT`            | `8480`.                                                                                                                                                                                |
| `NOTLOST_LOG_LEVEL`       | `info`.                                                                                                                                                                                |
| `NOTLOST_PROTECTED_POOLS` | Empty: the pools the helper never exports or destroys.                                                                                                                                 |

The units set the rest: `NOTLOST_DATABASE_PATH` (`/var/lib/notlost/notlost.db`, the one name both processes read), `NOTLOST_HELPER_SOCKET` (`/run/notlost/helper.sock`), and for the helper `NOTLOST_KEY_PATH` (`/etc/notlost/credentials/master.key`) and `NOTLOST_SMB_MOUNT_ROOT` (`/run/notlost/mnt`).

## systemd units

| Unit                     | Runs as   | What                                                                                                                                           |
| ------------------------ | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `notlost.service`        | `notlost` | The web process. `Type=notify`, `NotifyAccess=all`: it tells systemd it is ready after its migrations and `listen`.                            |
| `notlost-helper.socket`  | systemd   | `/run/notlost/helper.sock`: `SocketUser=notlost`, `SocketGroup=notlost`, `SocketMode=0600`, `DirectoryMode=0755`, `Accept=no`.                 |
| `notlost-helper.service` | root      | The helper, started by its socket (`Requires=` and `After=` it, no `[Install]`). `Restart=on-failure`, `KillMode=mixed`, `TimeoutStopSec=30s`. |
| `notlost-backup.service` | `notlost` | `Type=oneshot`: `node dist/cli.js backup` in `/opt/notlost/current/server`, with the web unit's sandbox.                                       |
| `notlost-backup.timer`   | systemd   | `OnCalendar=daily`, `Persistent=true` (a missed day runs at the next boot), `RandomizedDelaySec=30m`.                                          |

The installer enables `notlost-helper.socket`, `notlost.service` and `notlost-backup.timer`.

### Sandbox: the web unit (and the backup service)

`notlost.service` has the web process's own needs and nothing more: it listens on the LAN, reads and writes its database, and talks to the helper's socket. It has no `LoadCredential=` (the key is the helper's alone) and no `RuntimeDirectory=notlost` (the socket unit owns `/run/notlost`). `notlost-backup.service` uses the same hardening block.

| Setting                                             | Why                                                                                                                                  |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `NoNewPrivileges=yes`                               | No setuid escalation.                                                                                                                |
| `CapabilityBoundingSet=`                            | Empty: the process needs no capability.                                                                                              |
| `AmbientCapabilities=`                              | None are handed on.                                                                                                                  |
| `ProtectSystem=strict`                              | The whole file system is read-only except `StateDirectory=`.                                                                         |
| `ProtectHome=yes`                                   | No home folders.                                                                                                                     |
| `PrivateTmp=yes`                                    | Its own `/tmp`.                                                                                                                      |
| `PrivateDevices=yes`                                | No device nodes: the web process never touches a disk.                                                                               |
| `ProtectKernelTunables=yes`                         | No writes to `/proc/sys` and `/sys`.                                                                                                 |
| `ProtectKernelModules=yes`                          | No module loading.                                                                                                                   |
| `ProtectKernelLogs=yes`                             | No kernel log.                                                                                                                       |
| `ProtectControlGroups=yes`                          | Read-only cgroups.                                                                                                                   |
| `ProtectClock=yes`                                  | No clock changes.                                                                                                                    |
| `ProtectHostname=yes`                               | No hostname changes.                                                                                                                 |
| `ProtectProc=invisible`                             | Other users' processes are hidden.                                                                                                   |
| `ProcSubset=pid`                                    | Only the process entries of `/proc`.                                                                                                 |
| `RestrictNamespaces=yes`                            | No new namespaces.                                                                                                                   |
| `RestrictRealtime=yes`                              | No realtime scheduling.                                                                                                              |
| `RestrictSUIDSGID=yes`                              | No setuid or setgid files.                                                                                                           |
| `LockPersonality=yes`                               | Fixed execution domain.                                                                                                              |
| `RemoveIPC=yes`                                     | Its IPC objects go with the unit.                                                                                                    |
| `RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6`  | The helper's Unix socket and the LAN.                                                                                                |
| `SystemCallArchitectures=native`                    | No foreign-ABI system calls.                                                                                                         |
| `SystemCallFilter=@system-service`                  | Ordinary service calls only.                                                                                                         |
| `SystemCallFilter=~@privileged @mount`              | Takes the privileged and mount groups out again.                                                                                     |
| `MemoryDenyWriteExecute=no`                         | V8's JIT needs memory that is writable and executable, so this protection stays off.                                                 |
| `InaccessiblePaths=/etc/notlost/credentials`        | The key and the credentials are out of reach, whatever the file modes say ([0006](decisions/0006-layout-backups-and-host-tools.md)). |
| `StateDirectory=notlost`, `StateDirectoryMode=0700` | `/var/lib/notlost` is the only writable place, and private.                                                                          |
| `UMask=0077`                                        | Files it creates are private.                                                                                                        |

The install fails when `systemd-analyze security --threshold` finds an exposure above 2.0 in `notlost.service` or `notlost-backup.service`.

Measured on the NAS host (systemd 257, Debian 13 / Proxmox VE, NotLost 0.1.0): `notlost.service` 1.5, `notlost-backup.service` 1.4 ([acceptance](research/acceptance-nas.md)).

### Sandbox: the helper unit

The helper runs as root and has **no mount namespace**. It has none of `ProtectSystem`, `ProtectHome`, `PrivateTmp`, `PrivateDevices`, `ReadOnlyPaths` or `ProtectKernel*`:

- `zpool import`, `zfs mount` and `mount.cifs` have to land in the host's mount namespace. In a private one the pools and shares would be mounted where nothing else can see them.
- Waking and sleeping a disk is a USB bind or unbind: a write to `/sys/bus/usb/drivers/usb/bind` or `unbind` ([devices 0002](../devices/decisions/0002-wake-readiness-and-sleep.md)). That rules out `ProtectKernelTunables` and a read-only `/sys`.

Its hardening is capabilities, system calls, devices and sockets instead. Its exposure is printed by the installer, not limited: on the NAS host (systemd 257, NotLost 0.1.0) it measured 4.9 ([acceptance](research/acceptance-nas.md)), and 5.1 on NotLost 1.16.0 ([Manage disk acceptance](research/acceptance-nas-disk-management.md)). Under it, the disk preparation's `lsblk`, `wipefs`, `sgdisk` and `udevadm settle` run.

| Setting                                                       | Why                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NoNewPrivileges=yes`                                         | Nothing it runs gains more than it has.                                                                                                                                                                                                                                                                                                                                                                                          |
| `AmbientCapabilities=`                                        | None are handed on to what it runs.                                                                                                                                                                                                                                                                                                                                                                                              |
| `RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK` | Its socket, SMB over the network, and netlink for `mount.cifs` and the kernel's uevents.                                                                                                                                                                                                                                                                                                                                         |
| `RestrictNamespaces=yes`                                      | It never creates namespaces.                                                                                                                                                                                                                                                                                                                                                                                                     |
| `RestrictRealtime=yes`                                        | No realtime scheduling.                                                                                                                                                                                                                                                                                                                                                                                                          |
| `LockPersonality=yes`                                         | Fixed execution domain.                                                                                                                                                                                                                                                                                                                                                                                                          |
| `SystemCallArchitectures=native`                              | No foreign-ABI system calls.                                                                                                                                                                                                                                                                                                                                                                                                     |
| `SystemCallFilter=@system-service @mount`                     | Ordinary service calls, plus the mount group `mount.cifs`, `zfs mount` and `umount` need.                                                                                                                                                                                                                                                                                                                                        |
| `UMask=0077`                                                  | Files it creates are private.                                                                                                                                                                                                                                                                                                                                                                                                    |
| `DevicePolicy=closed`                                         | Only the devices listed next.                                                                                                                                                                                                                                                                                                                                                                                                    |
| `DeviceAllow=/dev/zfs rw`                                     | Every `zpool` and `zfs` command talks to the kernel through it.                                                                                                                                                                                                                                                                                                                                                                  |
| `DeviceAllow=block-sd rw`                                     | The pools' disks are USB SCSI disks (`sd*`), which ZFS opens to import, scan and write.                                                                                                                                                                                                                                                                                                                                          |
| `MemoryDenyWriteExecute=no`                                   | V8's JIT.                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `CapabilityBoundingSet=`                                      | Only the capabilities below. It lists the commands the helper runs: `zpool` and `zfs` (import, export, mount, unmount, snapshot, destroy, hold, release), `mount.cifs` and `umount`, `hdparm -y`, `smartctl -x`, `lsblk`, `wipefs`, `sgdisk`, `udevadm settle`, `zpool labelclear`, `zdb -l` (read-only, a leaf's ZFS label), the sysfs writes, and `rsync -a --partial-dir=.rsync-partial --stats` as the host adapter runs it. |

| Capability            | Why                                                                                                                                                                                                       |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CAP_SYS_ADMIN`       | `mount.cifs`, `umount` and `zfs mount` mount and unmount; the ZFS ioctls behind `zpool` and `zfs` check it.                                                                                               |
| `CAP_DAC_OVERRIDE`    | Writes to root-only files: the sysfs `bind` and `unbind` files, mount points, and rsync's writes into pools whatever their owner.                                                                         |
| `CAP_DAC_READ_SEARCH` | Reads and searches what rsync copies from a share, whatever its modes (an SMB mount presents the server's files as the mounting user's).                                                                  |
| `CAP_FOWNER`          | rsync's `-p` and `-t` set modes and times on files owned by someone else.                                                                                                                                 |
| `CAP_CHOWN`           | rsync's `-o` and `-g` (part of `-a`) set owners and groups.                                                                                                                                               |
| `CAP_FSETID`          | rsync keeps the setuid and setgid bits (`-p`) and does not lose them to a write.                                                                                                                          |
| `CAP_MKNOD`           | rsync's `-D` (part of `-a`) recreates device nodes and special files. Nothing preserves file capabilities (no `-X`), so there is no `CAP_SETFCAP`.                                                        |
| `CAP_SYS_RAWIO`       | `hdparm -y` sends the ATA STANDBY IMMEDIATE command through SG_IO passthrough, which `usb.spinDown` uses to stop a disk before it sleeps. `smartctl` reads SMART data the same way for `disk.readHealth`. |

`CAP_SYS_RAWIO` is only for `hdparm -y` and `smartctl` on the disks of `DeviceAllow=block-sd rw`. Nothing else uses `SG_IO`.

The disk-preparation commands need no new setting. They open `/dev/sd*` partitions (the `block-sd` class) and follow `/dev/disk/by-id` and `by-partuuid` symlinks to them. `sgdisk` asks the kernel to re-read the partition table (`BLKRRPART`), which `CAP_SYS_ADMIN` allows, and `ioctl` is in `@system-service`. `udevadm settle` uses `AF_UNIX` and `AF_NETLINK`, both allowed, and the unit has no mount namespace, so `/run/udev` is visible. Loop devices are for tests only and the helper never touches them. Acceptance on the real host confirms this ([README](README.md), open question 1). smartctl opens `/dev/sd*`, never `/dev/sg*`, so it needs no other device and no other capability.

`DevicePolicy=closed` also decides which device nodes may be made, and no `DeviceAllow=` grants `m`, so a device node in a source still fails to copy (rsync reports a partial transfer) while FIFOs and sockets copy without any capability. Copying device nodes would need `m` for every device class, so the Acceptance Task decides between that and the host adapter passing `--no-devices`, which would make `CAP_MKNOD` unnecessary.

## Starting, the start check and rollback

An install or upgrade, in order:

1. Unpack to `/opt/notlost/<version>`.
2. Install the units and `/usr/local/bin/notlost`, then `daemon-reload`.
3. Enable `notlost-helper.socket`, `notlost.service` and `notlost-backup.timer`.
4. On an upgrade, write the marker `/opt/notlost/.upgrade-started`, naming the release it replaces, then switch `current`. Its time bounds the backup a rollback restores, and its content is the release a rollback goes back to.
5. Restart `notlost-helper.service` (if it is active) and `notlost.service`. An upgrade therefore cancels running rsync runs; the sync marks them interrupted ([sync 0005](../sync/decisions/0005-failures-cancel-and-notices.md)).
6. **Start check.** The restart must succeed (`Type=notify`: the web process sends READY after its migrations and `listen`), and `GET http://$NOTLOST_HOST:$NOTLOST_PORT/api/health` must answer 200 within 60 seconds, each attempt capped at 3 seconds.
7. `systemd-analyze security --threshold` on `notlost.service` and `notlost-backup.service`: an exposure above 2.0 fails the install. The helper's exposure is printed only.
8. Audit the paths in the table above, then remove releases other than the one in use and the one before it.

**Automatic rollback.** When the start check fails during an upgrade:

1. Stop `notlost.service`.
2. Restore the newest `backups/pre-migration-*.sqlite` that is not older than the time marker as `notlost.db`, remove `notlost.db-wal` and `notlost.db-shm`, and give the file to `notlost`. With no such backup (no migration ran) the database stays as it is.
3. Run the previous release's `installer/install.sh --activate`, which installs that release's units, switches `current` back, restarts the services and checks them.
4. Exit non-zero, pointing at `journalctl -u notlost`.

On a first install a failed start just fails with that hint. `install.sh --rollback` (`sudo notlost rollback`) does the same by hand, going back to the release the marker names, and refuses when there is no marker or that release is gone. A rollback removes the marker, so a second one refuses instead of going forward again.

## Backups

All are in `/var/lib/notlost/backups/`. The database ones are made with `VACUUM INTO`. None holds the key; the `config.env` copy holds the install's settings ([0006](decisions/0006-layout-backups-and-host-tools.md)).

| Name                                   | Made by                                               | Kept                                                                                |
| -------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `notlost-<UTC timestamp>.sqlite`       | `notlost-backup.timer`, `notlost backup`              | The newest 7.                                                                       |
| `pre-migration-<UTC timestamp>.sqlite` | The web process, before it applies pending migrations | Until the next successful migration replaces it. Scheduled backups never delete it. |
| `notlost-<UTC timestamp>.config.env`   | `notlost backup` (mode 0600)                          | The newest 7.                                                                       |
| `pre-restore.sqlite`                   | `notlost restore`                                     | The newest only.                                                                    |

The timestamp is `YYYYMMDDTHHMMSSZ`, so names sort in time order.

## `notlost setup`, `doctor` and `uninstall`

`doctor` only reads and exits 1 on a problem. `setup` fixes what it can, then runs `doctor`. The checks, in order:

- Host tools: `rsync`, `cifs-utils`, `hdparm`, `smartmontools` (`smartctl`), `gdisk` (`sgdisk`), `wipefs`, `lsblk`, `udevadm` and ZFS tools of a version [0006](decisions/0006-layout-backups-and-host-tools.md) accepts.
- ZFS readiness: `/dev/zfs` exists and `zpool list -H` runs.
- Owners and modes: the installer's `audit_layout`, that is the table above.
- The service user `notlost` exists.
- The key file is there, a regular file of mode 600 owned by `root:root`. Only its metadata is read.
- `notlost-helper.socket`, `notlost.service` and `notlost-backup.timer` are enabled.

`setup` installs only a missing `rsync`, `cifs-utils`, `hdparm`, `smartmontools` or `gdisk`, with apt. It puts back the owners and modes of the paths that exist, runs `systemd-sysusers` for the service user and enables the units. It never installs ZFS (a missing or old ZFS is a warning) and never touches `master.key`.

`notlost uninstall` stops and disables the units, then removes the units, `/opt/notlost` and `/usr/local/bin/notlost`. It keeps `/etc/notlost` (config and key), `/var/lib/notlost` (database and backups), the user and `/usr/lib/sysusers.d/notlost.conf`. `--purge` removes those too, after `purge notlost` is typed on a terminal ([0005](decisions/0005-management-command.md)).
