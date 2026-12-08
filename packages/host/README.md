# @notlost/host

Host ports and adapters ([platform 0014](../../docs/platform/decisions/0014-host-adapters-and-testing.md)): `UsbPort`, `FileSystemPort`, `ZfsPort`, `DiskPreparationPort`, `SmbPort`, `RsyncPort` and `SmartPort`.

- `FileSystemPort` ([platform 0015](../../docs/platform/decisions/0015-file-system-port.md)): pools, datasets, mounting and clearing a device's own labels, file-system neutral. `ZfsFileSystem` is its only implementation.
- `ZfsPort`: what only ZFS has, `zfs version`, snapshots and holds. `ZfsFileSystem` and `RealZfsPort` run on the same runner; the fakes are the two views of one `FakeZfsHost`, `.fileSystem` and `.zfs`, so they never disagree.
- `DiskPreparationPort`: reading a whole disk's partitions and signatures, wiping it and writing its partition table, with `lsblk`, `wipefs`, `sgdisk` and `udevadm`. A disk is named by its kernel name (`sdb`) only.

- `@notlost/host`: the port interfaces, shared errors and result types.
- `@notlost/host/real`: the command runner and the real adapters. Only the helper imports it.
- `@notlost/host/fakes`: in-memory fakes with seed helpers and failure injection, for `core` and `server` tests.

## Tests

- `pnpm test` runs parsing and argv tests (recorded output in `test/fixtures/<tool>/`, each file names its source), the contract suites against every fake, and against the real USB listing, SMB `isMounted`, SMART (on recorded smartctl output), disk preparation (on a simulator of `lsblk`, `wipefs`, `sgdisk` and `udevadm` in `test/support/diskSimulator.ts`) and rsync adapters (rsync is skipped when it is not installed). It needs no root, ZFS or USB disk.
- `pnpm test:zfs` runs the file-system and ZFS contracts against `ZfsFileSystem` and `RealZfsPort` on file-backed pools. It refuses to start unless it runs as root with `zpool` installed. It destroys only the pools it created.
- `pnpm test:disk` runs the disk-preparation contract against the real adapter on loop devices backed by sparse files (`losetup --partscan`); only these tests build the adapter to accept `loop<n>` names. It refuses to start unless it runs as root with `losetup`, `sgdisk`, `wipefs`, `lsblk` and `udevadm` installed. It detaches only the loop devices it attached.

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

### Disk preparation

Use a USB disk whose contents may be lost, here `sdX`. Check its kernel name with `lsblk` first: these steps destroy everything on it.

1. `readLayout("sdX")`: its size, table type and partitions (number, unique id, type, size, file system, label) match `lsblk --json --bytes -o NAME,PARTUUID,PARTTYPE,SIZE,FSTYPE,LABEL,PTTYPE /dev/sdX`, and its signatures match `wipefs --no-act /dev/sdX` and `wipefs --no-act /dev/sdX<n>` for each partition.
2. `writePartitionTable` on the disk while it has a table fails with `not-empty` and changes nothing.
3. `wipe("sdX")`: `lsblk /dev/sdX` shows no partition, `wipefs --no-act /dev/sdX` prints nothing, and `readLayout` is empty. `wipe` of a disk whose only partition is mounted or holds an imported pool fails, and the disk is untouched. (It wipes the partitions in order and stops at the first in use, so an earlier free one is already wiped; the helper's guards refuse such a disk before calling it, platform 0016.)
4. `writePartitionTable("sdX", [{ sizeBytes: 1024 MiB, typeGuid: <ZFS type> }, { sizeBytes: "rest", typeGuid: <ZFS type> }])`: `sgdisk --print /dev/sdX` shows the two partitions, the first exactly 1 GiB and aligned to 2048 sectors, and `ls -l /dev/disk/by-partuuid/` holds a link to `sdX1` and `sdX2` named by the unique ids it answered.
5. Record each output (`lsblk --json …`, `wipefs --no-act --json …`) and compare with `test/fixtures/lsblk/` and `test/fixtures/wipefs/`; replace the hand-written fixtures with the recorded ones.

### CIFS mount and unmount

1. `mount` with the right credentials: `findmnt <mount point>` shows `cifs` with `ro`, and `isMounted` is `true`.
2. Writing a file under the mount point fails (read-only).
3. `ps aux` and `cat /proc/<pid>/cmdline` while mounting show no password; the audit and server logs hold none either.
4. `unmount`: `isMounted` is `false`.
5. `mount` with a wrong password fails with reason `authentication-failed`, and with an unreachable server with `unreachable`. Neither message contains the password.
6. `mount` on a point that is already mounted fails with `already-mounted`.
