import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  addDisk,
  addPoolMember,
  generateSecretKey,
  migrate,
  openDatabase,
  smbShares,
  encryptSecret,
  loadSecretKey,
  type SecretKey,
} from "@notlost/core";
import type { FileSystemPort, ZfsPort } from "@notlost/host";
import {
  FakeDiskPreparation,
  FakeRsyncPort,
  FakeSmartPort,
  FakeSmbPort,
  FakeUsbPort,
  FakeZfsHost,
  type FakeFileSystem,
  type FakeZfsPort,
} from "@notlost/host/fakes";
import type { BlockUsageOptions } from "../blockUsage.ts";
import { createHelperContext, type HelperContext } from "../context.ts";
import type { MountpointRoots } from "../guards/properties.ts";
import type { HelperLogger } from "../types.ts";

export interface HelperFakes {
  readonly usb: FakeUsbPort;
  readonly zfsHost: FakeZfsHost;
  readonly fileSystem: FakeFileSystem;
  readonly zfs: FakeZfsPort;
  readonly diskPreparation: FakeDiskPreparation;
  readonly smb: FakeSmbPort;
  readonly rsync: FakeRsyncPort;
  readonly smart: FakeSmartPort;
}

/** The ZFS host makes pools on the fake disks, so a pool created on a disk's stable path marks that disk. */
export function createFakes(): HelperFakes {
  const diskPreparation = new FakeDiskPreparation();
  const zfsHost = new FakeZfsHost({ devices: diskPreparation });
  return {
    usb: new FakeUsbPort(),
    zfsHost,
    fileSystem: zfsHost.fileSystem,
    zfs: zfsHost.zfs,
    diskPreparation,
    smb: new FakeSmbPort(),
    rsync: new FakeRsyncPort(),
    smart: new FakeSmartPort(),
  };
}

export interface LoggedLine {
  readonly level: "debug" | "info" | "warn" | "error";
  readonly fields: Record<string, unknown>;
  readonly message: string | undefined;
}

export function createCapturingLogger(): HelperLogger & { readonly lines: LoggedLine[] } {
  const lines: LoggedLine[] = [];
  const record = (level: LoggedLine["level"]) => (fields: object, message?: string) => {
    lines.push({ level, fields: { ...fields }, message });
  };
  return { lines, debug: record("debug"), info: record("info"), warn: record("warn"), error: record("error") };
}

const NOW = "2026-01-01T00:00:00.000Z";

export interface SeedDisk {
  readonly id?: string;
  readonly vendor?: string;
  readonly product?: string;
  readonly serial?: string;
  /** The Pool's name; default `pool-<disk id>`. Ignored without `poolGuid`. */
  readonly poolName?: string | null;
  /** With a GUID, the Disk gets one Single Pool with one member on it; without, the Disk has no Pool. */
  readonly poolGuid?: string | null;
  /** The member's vdev GUID; default null, as a migrated Pool's member before its first wake. */
  readonly vdevGuid?: string | null;
}

export interface SeededDisk {
  readonly diskId: string;
  /** Null when no `poolGuid` was given. */
  readonly poolId: string | null;
}

export interface SeedShare {
  readonly id: string;
  readonly address: string;
  readonly username: string;
  readonly password: string;
}

export interface TestHost {
  readonly fakes: HelperFakes;
  readonly context: HelperContext;
  readonly logger: ReturnType<typeof createCapturingLogger>;
  readonly databasePath: string;
  readonly keyPath: string;
  readonly mountRoot: string;
  readonly key: SecretKey;
  /** A stored Disk, with one Pool when a pool GUID is given: what the helper's known-target checks read. */
  seedDisk(disk: SeedDisk): SeededDisk;
  /** One more member of a stored Pool, such as a Mirror's other side, on a stored Disk or on none. */
  seedPoolMember(poolId: string, vdevGuid: string, diskId?: string | null): void;
  seedShare(share: SeedShare): void;
}

export interface TestHostOptions {
  /** An existing empty directory the test owns. */
  readonly tmpDir: string;
  readonly fakes?: HelperFakes;
  /** Replaces the fake ZFS port in the context, such as a real one on a recording runner for argv tests. */
  readonly zfsPort?: ZfsPort;
  /** Replaces the fake file-system port in the context the same way. */
  readonly fileSystemPort?: FileSystemPort;
  readonly protectedPools?: readonly string[];
  readonly rootPool?: string | null;
  /** Where a mountpoint may be set, such as below the test's own folder. */
  readonly mountpointRoots?: MountpointRoots;
  /** Proc and sysfs trees the guards read block usage from, such as ones `writeBlockTree` made. */
  readonly blockUsage?: BlockUsageOptions;
  /** The confirmations' clock. */
  readonly now?: () => number;
  /** Leaves the key file out, to test `SecretKeyUnavailable`. */
  readonly withoutKey?: boolean;
}

/** A context on fake ports, a temp SQLite, a temp key file (root check off) and a temp mount root. */
export function createTestHost(options: TestHostOptions): TestHost {
  const { tmpDir } = options;
  const fakes = options.fakes ?? createFakes();
  const databasePath = join(tmpDir, "notlost.db");
  const keyPath = join(tmpDir, "master.key");
  const mountRoot = join(tmpDir, "mnt");
  mkdirSync(mountRoot, { recursive: true, mode: 0o700 });
  const writer = openDatabase(databasePath);
  migrate(writer);
  if (options.withoutKey !== true) writeFileSync(keyPath, generateSecretKey(), { mode: 0o600 });
  const key: SecretKey = options.withoutKey === true ? { bytes: Buffer.alloc(32) } : loadSecretKey(keyPath, { requireRootOwned: false });
  const logger = createCapturingLogger();
  const context = createHelperContext({
    version: "0.0.0-test",
    ports: { ...fakes, zfs: options.zfsPort ?? fakes.zfs, fileSystem: options.fileSystemPort ?? fakes.fileSystem },
    openDb: () => openDatabase(databasePath, { readonly: true }),
    keyPath,
    requireRootOwnedKey: false,
    mountRoot,
    protectedPools: options.protectedPools ?? [],
    detectRootPool: async () => options.rootPool ?? null,
    ...(options.mountpointRoots === undefined ? {} : { mountpointRoots: options.mountpointRoots }),
    ...(options.blockUsage === undefined ? {} : { blockUsage: options.blockUsage }),
    ...(options.now === undefined ? {} : { now: options.now }),
    logger,
  });
  let diskCounter = 0;
  return {
    fakes,
    context,
    logger,
    databasePath,
    keyPath,
    mountRoot,
    key,
    seedDisk({ id = `disk-${++diskCounter}`, vendor = "", product = "", serial = "", poolName = null, poolGuid = null, vdevGuid = null }) {
      const poolId = poolGuid === null ? null : `pool-${id}`;
      addDisk(
        writer.db,
        {
          disk: { id, label: id, usbVendor: vendor, usbProduct: product, usbSerial: serial, usbPort: "", usbModel: null, sizeBytes: null },
          pools:
            poolId === null || poolGuid === null
              ? []
              : [
                  {
                    pool: { id: poolId, name: poolName ?? poolId, guid: poolGuid, layout: "single" },
                    members: [
                      { diskId: id, vdevGuid, partitionUuid: null, partitionNumber: null, wholeDisk: vdevGuid === null ? null : true },
                    ],
                  },
                ],
        },
        NOW,
      );
      return { diskId: id, poolId };
    },
    seedPoolMember(poolId, vdevGuid, diskId = null) {
      addPoolMember(writer.db, poolId, { diskId, vdevGuid, partitionUuid: null, partitionNumber: null, wholeDisk: true });
    },
    seedShare({ id, address, username, password }) {
      const encryptedPassword = encryptSecret(key, password, { id, address, username });
      writer.db.insert(smbShares).values({ id, address, username, encryptedPassword, createdAt: NOW, updatedAt: NOW }).run();
    },
  };
}

/** Exports an imported pool and imports it again read-only, as `pool.importReadOnly` leaves it (devices 0012). */
export async function reopenReadOnly(fakes: HelperFakes, pool: string): Promise<void> {
  const found = (await fakes.fileSystem.listImportedPools()).find((candidate) => candidate.name === pool);
  if (found === undefined) throw new Error(`${pool} is not imported.`);
  await fakes.fileSystem.exportPool(pool);
  await fakes.fileSystem.importPool(found.guid, { readOnly: true });
}

/** What every operation that writes to a pool answers for one imported read-only, before any host command. */
export const readOnlyRefusal = (pool: string) => ({
  code: "NotAllowed",
  reason: "pool-read-only",
  message: `Pool ${pool} is open read-only.`,
});

/**
 * The fake file system reports `/<dataset>` as mount point; this points each dataset that has one at `<root>/<dataset>`
 * instead. A zvol, or a filesystem without a mountpoint, keeps none.
 */
export function relocateMountpoints(fakes: HelperFakes, root: string): void {
  const original = fakes.fileSystem.listDatasets.bind(fakes.fileSystem);
  fakes.fileSystem.listDatasets = async (pool) =>
    (await original(pool)).map((dataset) => ({ ...dataset, mountpoint: dataset.mountpoint === null ? null : join(root, dataset.name) }));
}
