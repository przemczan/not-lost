import { listKnownTargets, loadSecretKey, readSmbShare, type Database, type SecretKey, type SmbShareCredentials } from "@notlost/core";
import type { DiskPreparationPort, FileSystemPort, RsyncPort, SmartPort, SmbPort, UsbPort, ZfsPort } from "@notlost/host";
import { BlockUsage, type BlockUsageOptions } from "./blockUsage.ts";
import { ConfirmationStore } from "./confirmations.ts";
import { DatasetTargetGuard } from "./guards/datasetTarget.ts";
import { DiskTargetGuard } from "./guards/diskTarget.ts";
import { DEFAULT_MOUNTPOINT_ROOTS, type MountpointRoots } from "./guards/properties.ts";
import { PoolTargetGuard } from "./guards/poolTarget.ts";
import { PreparingDisks } from "./guards/preparingDisks.ts";
import { LockTable } from "./locks.ts";
import { PoolUse } from "./poolUse.ts";
import { RunRegistry } from "./runs/registry.ts";
import { TargetGuard, detectRootPool } from "./targets.ts";
import type { HelperLogger } from "./types.ts";

export interface HostPorts {
  readonly usb: UsbPort;
  readonly zfs: ZfsPort;
  readonly fileSystem: FileSystemPort;
  readonly diskPreparation: DiskPreparationPort;
  readonly smb: SmbPort;
  readonly rsync: RsyncPort;
  readonly smart: SmartPort;
}

/** Everything the operations share. One per running helper. */
export interface HelperContext {
  readonly version: string;
  readonly ports: HostPorts;
  readonly guard: TargetGuard;
  /** The checks of a disk a destructive operation names (platform 0016). */
  readonly diskTargets: DiskTargetGuard;
  /** The checks of a dataset or zvol a destructive operation names (platform 0016). */
  readonly datasetTargets: DatasetTargetGuard;
  /** The checks of a pool a destructive operation names (platform 0016). */
  readonly poolTargets: PoolTargetGuard;
  readonly preparingDisks: PreparingDisks;
  readonly confirmations: ConfirmationStore;
  readonly locks: LockTable;
  readonly poolUse: PoolUse;
  readonly runs: RunRegistry;
  /** The mounts the helper made: mount id to mount point. Only these can be unmounted or used as an rsync source. */
  readonly smbMounts: Map<string, string>;
  /** `NOTLOST_SMB_MOUNT_ROOT`, default `/run/notlost/mnt`. */
  readonly mountRoot: string;
  /** Where a mountpoint may be set: `/<pool>`, `/mnt`, `/media` and `/srv`, moved by tests only. */
  readonly mountpointRoots: MountpointRoots;
  /** Throws `SecretKeyUnavailableError` when the key is missing or badly permissioned. Read on each call. */
  readonly loadKey: () => SecretKey;
  /** Opens the database read-only for the read and closes it again. */
  readonly readShare: (id: string) => SmbShareCredentials | undefined;
  readonly logger: HelperLogger;
}

export interface HelperContextOptions {
  readonly version: string;
  readonly ports: HostPorts;
  /** Opens the database read-only. The helper closes it after each read, so it never holds a stale cache. */
  readonly openDb: () => Database;
  readonly keyPath: string;
  /** Always true outside tests: the key file must belong to root. */
  readonly requireRootOwnedKey: boolean;
  readonly mountRoot: string;
  readonly protectedPools: readonly string[];
  /** Tests only: where a mountpoint may be set. Default `DEFAULT_MOUNTPOINT_ROOTS`. */
  readonly mountpointRoots?: MountpointRoots;
  /** The pool that holds `/`. Defaults to reading `/proc/self/mountinfo`. */
  readonly detectRootPool?: () => Promise<string | null>;
  /** Where block usage is read from: `/proc`, `/sys` and `/dev` unless a test gives its own trees. */
  readonly blockUsage?: BlockUsageOptions;
  /** The clock of the confirmations, in milliseconds since the epoch. Default `Date.now`. */
  readonly now?: () => number;
  readonly logger: HelperLogger;
}

/** Reads from the database through a fresh read-only handle each time. */
function withDatabase<Result>(openDb: () => Database, read: (database: Database) => Result): Result {
  const database = openDb();
  try {
    return read(database);
  } finally {
    database.sqlite.close();
  }
}

export function createHelperContext(options: HelperContextOptions): HelperContext {
  const readKnownTargets = () => withDatabase(options.openDb, ({ db }) => listKnownTargets(db));
  const guard = new TargetGuard({
    usb: options.ports.usb,
    fileSystem: options.ports.fileSystem,
    readKnownTargets,
    protectedPools: options.protectedPools,
    detectRootPool: options.detectRootPool ?? (() => detectRootPool()),
  });
  const preparingDisks = new PreparingDisks();
  const blockUsage = new BlockUsage(options.blockUsage);
  const poolUse = new PoolUse();
  const diskTargets = new DiskTargetGuard({
    usb: options.ports.usb,
    fileSystem: options.ports.fileSystem,
    diskPreparation: options.ports.diskPreparation,
    blockUsage,
    preparingDisks,
    readKnownTargets,
    isSystemPool: (name) => guard.isSystemPool(name),
  });
  return {
    version: options.version,
    ports: options.ports,
    guard,
    diskTargets,
    datasetTargets: new DatasetTargetGuard({ guard, blockUsage, poolUse }),
    poolTargets: new PoolTargetGuard({
      usb: options.ports.usb,
      fileSystem: options.ports.fileSystem,
      guard,
      preparingDisks,
      isStoredDisk: (fingerprint) => diskTargets.isStoredDisk(fingerprint),
    }),
    preparingDisks,
    confirmations: new ConfirmationStore(options.now === undefined ? {} : { now: options.now }),
    locks: new LockTable(),
    poolUse,
    runs: new RunRegistry(),
    smbMounts: new Map(),
    mountRoot: options.mountRoot,
    mountpointRoots: options.mountpointRoots ?? DEFAULT_MOUNTPOINT_ROOTS,
    loadKey: () => loadSecretKey(options.keyPath, { requireRootOwned: options.requireRootOwnedKey }),
    readShare: (id) => withDatabase(options.openDb, ({ db }) => readSmbShare(db, id)),
    logger: options.logger,
  };
}
