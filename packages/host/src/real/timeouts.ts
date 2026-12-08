/** Default timeouts of the real adapters, in one place. */
export const USB_TIMEOUT_MS = 10_000;
/** A disk busy with a long command answers standby only once it is done. */
export const SPIN_DOWN_TIMEOUT_MS = 30_000;
/** `smartctl -x` reads every log the disk has, which takes a while through a USB bridge. */
export const SMART_TIMEOUT_MS = 60_000;
export const ZFS_QUICK_TIMEOUT_MS = 30_000;
/** `zdb -l` reads four labels of one device; a pool listing reads one per leaf, so a hung disk mustn't stall it. */
export const ZDB_LABEL_TIMEOUT_MS = 10_000;
/**
 * Import, export, create, destroy, attach and replace wait for the pool's disks and can take minutes; attach and replace
 * return once the resilver has started, not when it ends.
 */
export const ZFS_POOL_TIMEOUT_MS = 300_000;
/** `lsblk` and `wipefs --no-act` read a few sectors of one disk. */
export const DISK_READ_TIMEOUT_MS = 30_000;
/** `wipefs --all` and `sgdisk` write a few sectors at each end of a disk, then wait for the kernel to re-read it. */
export const DISK_WRITE_TIMEOUT_MS = 120_000;
/** `udevadm settle` waits for the events a new or wiped partition table makes. */
export const UDEV_SETTLE_TIMEOUT_MS = 180_000;
export const SMB_MOUNT_TIMEOUT_MS = 60_000;
export const SMB_UNMOUNT_TIMEOUT_MS = 30_000;
/** A runaway guard only: a first sync of a large share takes hours. */
export const RSYNC_TIMEOUT_MS = 24 * 60 * 60 * 1000;
/** Time between SIGTERM and SIGKILL. */
export const KILL_GRACE_MS = 5_000;
