import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { disks, generateSecretKey, migrate, openDatabase, smbShares, encryptSecret, loadSecretKey, type SecretKey } from "@notlost/core";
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

export function createFakes(): HelperFakes {
  const zfsHost = new FakeZfsHost();
  return {
    usb: new FakeUsbPort(),
    zfsHost,
    fileSystem: zfsHost.fileSystem,
    zfs: zfsHost.zfs,
    diskPreparation: new FakeDiskPreparation(),
    smb: new FakeSmbPort(),
    rsync: new FakeRsyncPort(),
    smart: new FakeSmartPort(),
  };
}

export interface LoggedLine {
  readonly level: "info" | "warn" | "error";
  readonly fields: Record<string, unknown>;
  readonly message: string | undefined;
}

export function createCapturingLogger(): HelperLogger & { readonly lines: LoggedLine[] } {
  const lines: LoggedLine[] = [];
  const record = (level: LoggedLine["level"]) => (fields: object, message?: string) => {
    lines.push({ level, fields: { ...fields }, message });
  };
  return { lines, info: record("info"), warn: record("warn"), error: record("error") };
}

const NOW = "2026-01-01T00:00:00.000Z";

export interface SeedDisk {
  readonly id?: string;
  readonly vendor?: string;
  readonly product?: string;
  readonly serial?: string;
  readonly poolName?: string | null;
  readonly poolGuid?: string | null;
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
  /** The known-disk table the helper reads. */
  seedDisk(disk: SeedDisk): void;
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
    seedDisk({ id = `disk-${++diskCounter}`, vendor = "", product = "", serial = "", poolName = null, poolGuid = null }) {
      writer.db
        .insert(disks)
        .values({
          id,
          label: id,
          usbVendor: vendor,
          usbProduct: product,
          usbSerial: serial,
          usbPort: "",
          poolName,
          poolGuid,
          createdAt: NOW,
          updatedAt: NOW,
        })
        .run();
    },
    seedShare({ id, address, username, password }) {
      const encryptedPassword = encryptSecret(key, password, { id, address, username });
      writer.db.insert(smbShares).values({ id, address, username, encryptedPassword, createdAt: NOW, updatedAt: NOW }).run();
    },
  };
}

/**
 * The fake file system reports `/<dataset>` as mount point; this points each dataset that has one at `<root>/<dataset>`
 * instead. A volume, or a filesystem without a mountpoint, keeps none.
 */
export function relocateMountpoints(fakes: HelperFakes, root: string): void {
  const original = fakes.fileSystem.listDatasets.bind(fakes.fileSystem);
  fakes.fileSystem.listDatasets = async (pool) =>
    (await original(pool)).map((dataset) => ({ ...dataset, mountpoint: dataset.mountpoint === null ? null : join(root, dataset.name) }));
}
