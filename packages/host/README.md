# @notlost/host

Host ports and adapters ([platform 0014](../../docs/platform/decisions/0014-host-adapters-and-testing.md)): `UsbPort`, `ZfsPort`, `SmbPort`, `RsyncPort` and `SmartPort`.

- `@notlost/host`: the port interfaces, shared errors and result types.
- `@notlost/host/real`: the command runner and the real adapters. Only the helper imports it.
- `@notlost/host/fakes`: in-memory fakes with seed helpers and failure injection, for `core` and `server` tests.

## Tests

- `pnpm test` runs parsing and argv tests (recorded output in `test/fixtures/<tool>/`, each file names its source), the contract suites against every fake, and against the real USB listing, SMB `isMounted`, SMART (on recorded smartctl output) and rsync adapters (rsync is skipped when it is not installed). It needs no root, ZFS or USB disk.
- `pnpm test:zfs` runs the ZFS contract against the real adapter on file-backed pools. It refuses to start unless it runs as root with `zpool` installed.

## Manual checks on real hardware

Run these on the NAS with a real USB disk and a real SMB server. The Acceptance Task runs them. Use a disk with a ZFS pool and a share you may mount.

### USB list, bind and unbind

1. Attach the disk. List it: its `busId`, vendor, product and serial must match `lsusb -v` and `/sys/bus/usb/devices/<busId>/`. Root hubs (`usb2`), interfaces (`2-1:1.0`) and deep ports must not appear.
2. `status(busId)` is `bound` while `ls /sys/bus/usb/drivers/usb/` lists the bus id.
3. `unbind(busId)`: the disk powers down, `status` is `unbound`, and the bus id is gone from `/sys/bus/usb/drivers/usb/`.
4. `bind(busId)`: the disk spins up, `status` is `bound`, and the bus id is back in `/sys/bus/usb/drivers/usb/`.
5. `status` of a bus id that does not exist is `absent`. `bind` of it fails with `UsbDeviceAbsent`.

### SMART read

1. `read(<kernel name>)` of a SATA disk in a USB enclosure gives a `report` whose model, serial and power-on hours match `smartctl -x -d sat /dev/<name>`.
2. An NVMe disk in a JMicron, Realtek or ASMedia enclosure gives a `report` with `protocol: "nvme"` (smartctl's own detection, after `-d sat` is refused).
3. A bridge without pass-through gives `unavailable` with "This USB adapter doesn't pass SMART data through.", and no error.
4. Record each output with `smartctl --json -x … > file; echo $?` and compare with `test/fixtures/smartctl/`.

### CIFS mount and unmount

1. `mount` with the right credentials: `findmnt <mount point>` shows `cifs` with `ro`, and `isMounted` is `true`.
2. Writing a file under the mount point fails (read-only).
3. `ps aux` and `cat /proc/<pid>/cmdline` while mounting show no password; the audit and server logs hold none either.
4. `unmount`: `isMounted` is `false`.
5. `mount` with a wrong password fails with reason `authentication-failed`, and with an unreachable server with `unreachable`. Neither message contains the password.
6. `mount` on a point that is already mounted fails with `already-mounted`.
