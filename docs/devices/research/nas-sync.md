# nas-sync: devices (USB power, identity, ZFS pool)

How the reference Bash tool powers a USB disk on and off, recognises it again, and imports or exports its ZFS pool. Read it before designing the devices domain. It describes `nas-sync`; it is not a design to copy.

Sources: `nas-sync/lib/usb.sh`, `nas-sync/lib/zfs.sh`, `nas-sync/lib/common.sh`, and the menus in `nas-sync/nas-sync`.

## What a device is

A configured device is `{id, label, pool, identity?}` in `config.json` (`add_device`, `update_device`, `device_set_identity` in `common.sh` and `usb.sh`).

- `id` is the sysfs bus id, such as `usb2` (a hub) or `2-1.3` (a port). It is also the name used for bind and unbind.
- `pool` is the ZFS pool name on the disk.
- `identity` is the optional fingerprint `vendor:product:serial`.
- Removing a device also removes its sync tasks (`remove_device`) and its crontab line (`cron_remove_device`).

## Discovery

`usb_list_discovered` lists `/sys/bus/usb/devices/*` and skips root hubs (`usb[0-9]*`), interfaces (`*:*`) and ids with three dots (`*.*.*.*`).

`usb_list_all_device_ids` shows configured devices first, then discovered ones that no configured device represents (`usb_discovered_is_configured`). A discovered id counts as configured when:

1. It equals a configured id.
2. Its fingerprint equals the configured identity (or the live fingerprint of the configured id).
3. A configured hub `usbN` covers every port on bus N (`usb_bus_number`).

## Status

`usb_get_status` returns:

- `active`: the id is listed in `/sys/bus/usb/drivers/usb` (bound).
- `asleep`: present in `/sys/bus/usb/devices` but not bound.
- `unknown`: neither.

## Identity and bus id drift

Bus ids can change across reboots or when the disk is plugged into another port. `usb_device_fingerprint` reads `idVendor`, `idProduct` and `serial` from sysfs. It returns nothing when vendor or product is missing; the serial may be empty, which gives `vendor:product:` and weakens the match.

`usb_capture_identity_if_needed` stores the fingerprint the first time a configured device is woken. Only the discovery matching uses the fingerprint. `usb_wakeup` and `usb_standby` still act on the configured `id`, so after drift the stored id may be stale.

## Wake (`usb_wakeup`)

Order:

1. If not bound: `echo <id> | tee /sys/bus/usb/drivers/usb/bind`, then a fixed `sleep 15` for spin-up. If bound, skip.
2. Capture the identity if missing.
3. `zfs_pool_import <pool>`.
4. `zfs_mount_all` (`zfs mount -a`, which mounts every pool, not only this one).

## Standby (`usb_standby`)

Order:

1. If the pool is imported, `zfs_ensure_pool_exported`:
   - returns 0 when not imported;
   - returns 2 when datasets are mounted and `auto_umount` is not `true` (`usb_standby` passes `true` by default, so a run's sleep unmounts on its own);
   - otherwise unmounts every mounted dataset, then `zpool export`.
2. Abort if the pool is still imported.
3. `usb_unbind`: `echo <id> | tee /sys/bus/usb/drivers/usb/unbind`. Its result is not checked.

The TUI path (`action_put_device_to_sleep` in `nas-sync`) does the same by hand with confirmations. If the pool is not imported, it offers to unbind straight away.

## ZFS commands (`zfs.sh`)

| Function               | Command                                                                      |
| ---------------------- | ---------------------------------------------------------------------------- |
| `zfs_pool_imported`    | `zpool list -H -o name`, exact match                                         |
| `zfs_pool_import`      | `zpool import -f <pool>` (forced), skipped if imported                       |
| `zfs_pool_export`      | `zpool export <pool>`                                                        |
| mounted datasets       | `zfs list -r -H -t filesystem -o name,mounted <pool>`, keep `mounted == yes` |
| `zfs_pool_unmount_all` | `zfs umount <dataset>` per dataset, child datasets first (`tac`)             |
| `zfs_mount_all`        | `zfs mount -a`                                                               |
| `zfs_pool_mount_all`   | `zfs mount <dataset>` for `mounted=no` and `canmount!=off`, per pool         |
| `zfs_pool_status_text` | `zpool list`, `zpool status`, `zfs list -r` for the pool                     |

## Gotchas

- Import and export are idempotent because each checks `zfs_pool_imported` first.
- `zpool import -f` overrides the "pool in use by another system" guard.
- `zfs_pool_mount_all` also mounts `canmount=noauto` datasets; `zfs mount -a` does not.
- The 15 s spin-up wait is a fixed sleep, not a readiness check.
- Wake and standby run as root (sysfs writes, `zpool`).
- Status checks use `ls | grep -qxF`, which is fragile if the sysfs layout changes.
