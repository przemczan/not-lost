import { readFile } from "node:fs/promises";
import type { KnownPool, KnownTargets } from "@notlost/core";
import { usbFingerprint, type Dataset, type ImportedPool, type FileSystemPort, type UsbDisk, type UsbPort } from "@notlost/host";
import { parseMountInfo } from "./mountinfo.ts";
import { notAllowed, notFound } from "./failure.ts";

export interface TargetGuardOptions {
  readonly usb: UsbPort;
  readonly fileSystem: FileSystemPort;
  /** Opens the database read-only, reads the identity of the known Disks and Pools and closes it: no stale cache. */
  readonly readKnownTargets: () => KnownTargets;
  /** `NOTLOST_PROTECTED_POOLS`. */
  readonly protectedPools: readonly string[];
  /** The pool that holds `/`, or null when `/` is not on ZFS. */
  readonly detectRootPool: () => Promise<string | null>;
}

/**
 * Decides whether a target is one the helper may change (platform 0003): a known disk's, or one the helper
 * itself bound or imported since it started. System pools are refused first, before any table lookup.
 */
export class TargetGuard {
  private readonly boundFingerprints = new Set<string>();
  private readonly importedGuids = new Set<string>();

  private readonly options: TargetGuardOptions;

  constructor(options: TargetGuardOptions) {
    this.options = options;
  }

  /** A USB device that `listDisks()` shows. */
  async listedUsbDevice(busId: string): Promise<UsbDisk> {
    const device = (await this.options.usb.listDisks()).find((candidate) => candidate.busId === busId);
    if (device === undefined) throw notFound(`USB device ${busId} is not present.`);
    return device;
  }

  /** A listed USB device whose fingerprint is a known disk's or was bound by the helper. */
  async knownUsbDevice(busId: string): Promise<UsbDisk> {
    const device = await this.listedUsbDevice(busId);
    if (!this.isKnownFingerprint(device.fingerprint)) throw notAllowed(`USB device ${busId} is not a known disk.`);
    return device;
  }

  noteBound(device: UsbDisk): void {
    this.boundFingerprints.add(device.fingerprint);
  }

  isKnownFingerprint(fingerprint: string): boolean {
    return (
      this.boundFingerprints.has(fingerprint) ||
      this.options.readKnownTargets().disks.some((disk) => usbFingerprint(disk.usbVendor, disk.usbProduct, disk.usbSerial) === fingerprint)
    );
  }

  noteImported(guid: string): void {
    this.importedGuids.add(guid);
  }

  isKnownPoolGuid(guid: string): boolean {
    return this.importedGuids.has(guid) || this.storedPool(guid) !== undefined;
  }

  /** The stored Pool with this GUID, with the vdev GUIDs of its members known so far; never one only the helper imported. */
  storedPool(guid: string): KnownPool | undefined {
    return this.options.readKnownTargets().pools.find((pool) => pool.guid === guid);
  }

  /** Whether a pool name is a system pool: the one holding `/` or one in `NOTLOST_PROTECTED_POOLS`. */
  async isSystemPool(name: string): Promise<boolean> {
    if (this.options.protectedPools.includes(name)) return true;
    return (await this.options.detectRootPool()) === name;
  }

  /** Refuses a system pool by name. Run before every lookup of the known Disks and Pools. */
  async refuseSystemPool(name: string): Promise<void> {
    if (await this.isSystemPool(name)) throw notAllowed(`${name} is a system pool.`);
  }

  /** A pool that is imported and known, and not a system pool. `NotAllowed` or `NotFound` otherwise. */
  async knownImportedPool(name: string): Promise<ImportedPool> {
    await this.refuseSystemPool(name);
    const pool = (await this.options.fileSystem.listImportedPools()).find((candidate) => candidate.name === name);
    if (pool === undefined) throw notFound(`Pool ${name} is not imported.`);
    if (!this.isKnownPoolGuid(pool.guid)) throw notAllowed(`Pool ${name} is not a known disk's.`);
    return pool;
  }

  /** As `knownImportedPool`, for an operation that writes to the pool: one imported read-only is refused (`pool-read-only`). */
  async writableImportedPool(name: string): Promise<ImportedPool> {
    return refuseReadOnlyPool(await this.knownImportedPool(name));
  }

  /**
   * A known dataset (helper-spec): its pool, the first component of its name, is a known imported pool, and
   * `listDatasets` of that pool lists it, so a name that only looks like the pool's is refused (`NotFound`). With
   * `write`, for an operation that writes to it, a pool imported read-only is refused (`pool-read-only`).
   */
  async knownDataset(name: string, options: { readonly write?: boolean } = {}): Promise<KnownDataset> {
    const poolName = poolOfDataset(name);
    const pool = options.write === true ? await this.writableImportedPool(poolName) : await this.knownImportedPool(poolName);
    const datasets = await this.options.fileSystem.listDatasets(pool.name);
    const dataset = datasets.find((candidate) => candidate.name === name);
    if (dataset === undefined) throw notFound(`Dataset ${name} does not exist.`);
    return { pool, dataset, datasets };
  }
}

export interface KnownDataset {
  readonly pool: ImportedPool;
  readonly dataset: Dataset;
  /** Every dataset of the pool, as `listDatasets` answered. */
  readonly datasets: readonly Dataset[];
}

/** The pool, unless it is imported read-only (devices 0012): nothing may write to it then (`pool-read-only`). */
export function refuseReadOnlyPool(pool: ImportedPool): ImportedPool {
  if (pool.readOnly) throw notAllowed(`Pool ${pool.name} is open read-only.`, "pool-read-only");
  return pool;
}

/** The pool of a dataset: the first component of its name. */
export function poolOfDataset(dataset: string): string {
  return dataset.split("/", 1)[0] ?? dataset;
}

/** The pool that holds `/`, from the mount table: the first part of the source of a ZFS mount at `/`. */
export async function detectRootPool(mountInfoPath = "/proc/self/mountinfo"): Promise<string | null> {
  const entries = parseMountInfo(await readFile(mountInfoPath, "utf8"));
  const root = entries.findLast((entry) => entry.mountPoint === "/" && entry.fileSystemType === "zfs");
  return root === undefined ? null : (root.source.split("/")[0] ?? null);
}
