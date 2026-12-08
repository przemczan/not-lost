import { listKnownDisks, loadSecretKey, readSmbShare, type Database, type SecretKey, type SmbShareCredentials } from "@notlost/core";
import type { DiskPreparationPort, FileSystemPort, RsyncPort, SmartPort, SmbPort, UsbPort, ZfsPort } from "@notlost/host";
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
  readonly locks: LockTable;
  readonly poolUse: PoolUse;
  readonly runs: RunRegistry;
  /** The mounts the helper made: mount id to mount point. Only these can be unmounted or used as an rsync source. */
  readonly smbMounts: Map<string, string>;
  /** `NOTLOST_SMB_MOUNT_ROOT`, default `/run/notlost/mnt`. */
  readonly mountRoot: string;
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
  /** The pool that holds `/`. Defaults to reading `/proc/self/mountinfo`. */
  readonly detectRootPool?: () => Promise<string | null>;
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
  return {
    version: options.version,
    ports: options.ports,
    guard: new TargetGuard({
      usb: options.ports.usb,
      fileSystem: options.ports.fileSystem,
      readKnownDisks: () => withDatabase(options.openDb, ({ db }) => listKnownDisks(db)),
      protectedPools: options.protectedPools,
      detectRootPool: options.detectRootPool ?? (() => detectRootPool()),
    }),
    locks: new LockTable(),
    poolUse: new PoolUse(),
    runs: new RunRegistry(),
    smbMounts: new Map(),
    mountRoot: options.mountRoot,
    loadKey: () => loadSecretKey(options.keyPath, { requireRootOwned: options.requireRootOwnedKey }),
    readShare: (id) => withDatabase(options.openDb, ({ db }) => readSmbShare(db, id)),
    logger: options.logger,
  };
}
