/** The Add disk dialog over the disks list. */
export const ADD_DISK_PATH = "/disks/new";

/** Prepare a disk, its own page; with a bus id, the disk is picked and the page goes on at its first step not done. */
export const PREPARE_DISK_PATH = "/disks/prepare";

export const prepareDiskPath = (busId?: string): string =>
  busId === undefined ? PREPARE_DISK_PATH : `${PREPARE_DISK_PATH}?busId=${encodeURIComponent(busId)}`;

/** Add a pool on a Disk that is already added. */
export const addPoolPath = (diskId: string): string => `/disks/${encodeURIComponent(diskId)}/add-pool`;
