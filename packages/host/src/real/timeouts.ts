/** Default timeouts of the real adapters, in one place. */
export const USB_TIMEOUT_MS = 10_000;
/** A disk busy with a long command answers standby only once it is done. */
export const SPIN_DOWN_TIMEOUT_MS = 30_000;
/** `smartctl -x` reads every log the disk has, which takes a while through a USB bridge. */
export const SMART_TIMEOUT_MS = 60_000;
export const ZFS_QUICK_TIMEOUT_MS = 30_000;
/** Import and export wait for the pool's disks and can take minutes. */
export const ZFS_POOL_TIMEOUT_MS = 300_000;
export const SMB_MOUNT_TIMEOUT_MS = 60_000;
export const SMB_UNMOUNT_TIMEOUT_MS = 30_000;
/** A runaway guard only: a first sync of a large share takes hours. */
export const RSYNC_TIMEOUT_MS = 24 * 60 * 60 * 1000;
/** Time between SIGTERM and SIGKILL. */
export const KILL_GRACE_MS = 5_000;
