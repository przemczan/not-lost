import {
  datasetPropertyNameSchema,
  type CreatedPool,
  type DestroyedPool,
  type HelperErrorReason,
  type HostDiskLayout,
  type HostPartition,
  type HostPoolScan,
  type HostPoolSpace,
  type HostPoolStatus,
} from "@notlost/contracts";
import { randomUUID } from "node:crypto";
import {
  InvalidDatasetProperty,
  InvalidZvolSize,
  PoolInUseElsewhere,
  UsbDeviceAbsent,
  ZfsOperationFailed,
  type DatasetPropertyChanges,
  type DestroyCandidate,
  type SmartPort,
} from "@notlost/host";
import { fakeWholeDiskRef, type FakeDiskPreparation, type FakeUsbPort, type FakeZfsHost } from "@notlost/host/fakes";
import { HelperError, HelperUnavailable, type HelperClient } from "../../helper/index.ts";
import type { UsbDevice } from "./recognition.ts";

type Handler = (args: object) => Promise<unknown>;

const text = (args: object, key: string): string => String(Reflect.get(args, key));

const unsupported = (): never => {
  throw new Error("The fake helper client has no streams.");
};

const noop = (): void => undefined;

export interface FakeHelperClient extends HelperClient {
  /** Every call so far, as `operation` plus its arguments as JSON. */
  readonly calls: string[];
  /** The next call of the operation fails with this error. */
  failNext(operation: string, error: Error): void;
  /** Calls of the operation wait until the returned function is called; each call after it passes. */
  hold(operation: string): () => void;
  /** Every call fails as `HelperUnavailable` while true. */
  setUnavailable(unavailable: boolean): void;
  callsTo(operation: string): string[];
  /**
   * The scrub or resilver `pool.status` shows for the pool, by name; null for none. `pool.scrub` start sets a running
   * scrub, and stop cancels it.
   */
  setScan(pool: string, scan: HostPoolScan | null): void;
  /** Seeds what `disk.readLayout` reads on the disk; by default it is read from the pools on it, else empty. */
  setLayout(busId: string, layout: Partial<HostDiskLayout>): void;
  /** `disk.readLayout`, `disk.wipe` and their confirmation refuse the disk with this reason, as the helper's target checks; null for none. */
  refuseDisk(busId: string, refusal: { readonly reason: "target-in-use" | "target-system"; readonly message: string } | null): void;
  /**
   * The next `disk.wipe`, `pool.destroy`, `pool.replaceMirrorDisk` or `partition.clearDestroyedPool` answers `ok: false`,
   * and the next `pool.create`, `disk.writePartitionTable` or `disk.addPartition` fails, with the host's message.
   */
  hostFailsNext(
    operation:
      | "disk.wipe"
      | "pool.destroy"
      | "pool.replaceMirrorDisk"
      | "pool.create"
      | "disk.writePartitionTable"
      | "disk.addPartition"
      | "partition.clearDestroyedPool",
    message: string,
  ): void;
  /**
   * A destroyed pool's label on the Partition, as `zdb -l` reads it (platform 0017): `disk.readPoolSpaces` offers it as
   * `destroyed-pool` unless its GUID is a pool the host lists; `partition.clearDestroyedPool` clears it.
   */
  setDestroyedLabel(busId: string, partition: number, oldPool: DestroyedPool): void;
  /** The helper restarted: it no longer knows which disks are being prepared, nor the pools it created on them. */
  restart(): void;
  /** Whether the helper takes the disk as being prepared. */
  isBeingPrepared(busId: string): boolean;
  /**
   * Tells which USB disks are stored Disks, which `disk.readLayout` reads even while an imported pool holds them, as
   * the helper does (it reads the `disks` table). None by default.
   */
  knowStoredDisks(isStored: (device: UsbDevice) => boolean): void;
}

/** A scan of the kind that started now and is running, for `setScan`. */
export function runningScan(kind: HostPoolScan["kind"], progress = 0.25): HostPoolScan {
  return { kind, state: "running", progress, startedAt: new Date().toISOString(), finishedAt: null, bytesRepaired: 0, errors: 0 };
}

/** The scan ended as `state` says, for `setScan`. */
export function endedScan(scan: HostPoolScan, state: "finished" | "canceled" = "finished"): HostPoolScan {
  return { ...scan, state, progress: state === "finished" ? 1 : scan.progress, finishedAt: new Date().toISOString() };
}

/**
 * A helper client straight on the fake host ports: no socket, so tests that use fake timers need no real I/O.
 * It does not run the helper's own checks (known targets, locks); `startTestHelper` does, and the integration test uses it.
 */
/** The fake host ports behind the client. Without `smart`, `disk.readHealth` fails as an unknown operation. */
export interface FakeHelperPorts {
  readonly usb: FakeUsbPort;
  readonly zfsHost: FakeZfsHost;
  readonly smart?: SmartPort;
  /**
   * The disks the fake ZFS host was made with (`new FakeZfsHost({ devices })`), which `pool.attachMirrorDisk` and
   * `pool.replaceMirrorDisk` attach: each new disk is seeded there, empty and of its USB size, when first used.
   * Without them both fail as unknown operations.
   */
  readonly devices?: FakeDiskPreparation;
}

export function createFakeHelperClient(ports: FakeHelperPorts): FakeHelperClient {
  const { usb, zfsHost, smart, devices } = ports;
  const { fileSystem, zfs } = zfsHost;
  const scans = new Map<string, HostPoolScan | null>();
  const prepare = preparationState(usb, zfsHost, devices ?? null);
  const importedNamed = async (name: string) => {
    const pool = (await fileSystem.listImportedPools()).find((candidate) => candidate.name === name);
    if (pool === undefined) throw new HelperError("NotFound", `Pool ${name} is not imported.`);
    return pool;
  };
  /** The fake host's status, with the scan `setScan` seeded instead of the host's when there is one. */
  const poolStatus = async (args: object): Promise<{ status: HostPoolStatus }> => {
    const pool = await importedNamed(text(args, "pool"));
    const host = await fileSystem.poolStatus(pool.name);
    const scan = scans.has(pool.name) ? (scans.get(pool.name) ?? null) : host.scan;
    return { status: { state: host.state, members: host.members.map((member) => ({ ...member })), scan, dataErrors: 0, message: null } };
  };
  const poolScrub = async (args: object): Promise<object> => {
    const pool = await importedNamed(text(args, "pool"));
    const scan = scans.get(pool.name) ?? null;
    const running = scan?.state === "running";
    if (scan?.kind === "resilver" && running) throw new HelperError("CommandFailed", "The pool is resilvering.");
    if (Reflect.get(args, "action") === "start") {
      if (!running) scans.set(pool.name, runningScan("scrub", 0));
    } else if (scan !== null && running) scans.set(pool.name, endedScan(scan, "canceled"));
    return {};
  };
  /** A zvol's size; `NotFound` for none, `not-a-zvol` for a filesystem, as the helper's target checks. */
  const zvolSize = async (zvol: string): Promise<number> => {
    const row = (await fileSystem.listDatasets(poolOf(zvol))).find((dataset) => dataset.name === zvol);
    if (row === undefined) throw new HelperError("NotFound", `Dataset ${zvol} does not exist.`);
    if (row.type !== "zvol" || row.sizeBytes === null)
      throw new HelperError("NotAllowed", `${zvol} is not a zvol.`, { reason: "not-a-zvol" });
    return row.sizeBytes;
  };
  const handlers: Record<string, Handler> = {
    "usb.list": async () => ({ devices: await usb.listDisks() }),
    "usb.status": async (args) => ({ status: await usb.status(text(args, "busId")) }),
    "usb.bind": async (args) => usb.bind(text(args, "busId")).then(() => ({})),
    "usb.unbind": async (args) => usb.unbind(text(args, "busId")).then(() => ({})),
    "usb.spinDown": async (args) => {
      const busId = text(args, "busId");
      const device = (await usb.listDisks()).find((candidate) => candidate.busId === busId);
      if (device === undefined || device.blockDevices.length === 0)
        throw new HelperError("NotFound", `USB device ${busId} has no block device.`);
      for (const blockDevice of device.blockDevices) await usb.spinDown(blockDevice);
      return {};
    },
    "disk.readHealth": async (args) => {
      if (smart === undefined) throw new HelperError("UnknownOperation", "disk.readHealth");
      const busId = text(args, "busId");
      const device = (await usb.listDisks()).find((candidate) => candidate.busId === busId);
      const blockDevice = device?.blockDevices[0];
      if (blockDevice === undefined) throw new HelperError("NotFound", `USB device ${busId} has no block device.`);
      return smart.read(blockDevice);
    },
    "pool.listImportable": async () => ({ pools: prepare.visible(await fileSystem.listImportablePools()) }),
    "pool.listImported": async () => ({ pools: prepare.visible(await fileSystem.listImportedPools()) }),
    ...prepare.handlers,
    "pool.import": async (args) => fileSystem.importPool(text(args, "guid")).then(() => ({})),
    "pool.importForce": async (args) => fileSystem.importPool(text(args, "guid"), { force: true }).then(() => ({})),
    "pool.importReadOnly": async (args) => fileSystem.importPool(text(args, "guid"), { readOnly: true }).then(() => ({})),
    "pool.export": async (args) => fileSystem.exportPool(text(args, "pool")).then(() => ({})),
    "pool.status": poolStatus,
    "pool.scrub": poolScrub,
    "dataset.list": async (args) => ({ datasets: await fileSystem.listDatasets(text(args, "pool")) }),
    "dataset.mount": async (args) => fileSystem.mountDataset(text(args, "dataset")).then(() => ({})),
    "dataset.unmount": async (args) => fileSystem.unmountDataset(text(args, "dataset")).then(() => ({})),
    // The changes as the request gave them: the route's schema checked them, and the fake port checks what applies.
    "dataset.create": async (args) => fileSystem.createDataset(text(args, "dataset"), propertyChanges(args, "properties")).then(() => ({})),
    "dataset.getProperties": async (args) => ({
      properties: await fileSystem.getProperties(text(args, "dataset")),
      compressionAlgorithms: [...fileSystem.compressionAlgorithms()],
    }),
    "dataset.setProperties": async (args) =>
      fileSystem.setProperties(text(args, "dataset"), propertyChanges(args, "changes") ?? {}).then(() => ({})),
    "dataset.rename": async (args) => fileSystem.renameDataset(text(args, "dataset"), text(args, "newName")).then(() => ({})),
    // No guards and no confirmation check: `startTestHelper` runs the helper's own.
    "dataset.destroy": async (args) => {
      const dataset = text(args, "dataset");
      const plan = await fileSystem.destroy(dataset, { dryRun: true });
      const outcome = await fileSystem.destroy(dataset, { dryRun: false });
      return outcome.ok
        ? { ok: true, message: null, goes: destroyGoes(outcome.candidates), reclaimBytes: outcome.reclaimBytes }
        : { ok: false, message: outcome.message, goes: destroyGoes(plan.candidates), reclaimBytes: 0 };
    },
    // As the helper's own checks: an existing name is `name-taken`. Out of space is the host's failure.
    "zvol.create": async (args) => {
      const zvol = text(args, "zvol");
      if ((await fileSystem.listDatasets(poolOf(zvol))).some((dataset) => dataset.name === zvol)) {
        throw new HelperError("NotAllowed", `${zvol} already exists.`, { reason: "name-taken" });
      }
      await fileSystem.createZvol(zvol, Number(Reflect.get(args, "sizeBytes")), { sparse: Reflect.get(args, "sparse") === true });
      return {};
    },
    // No confirmation check: `startTestHelper` runs the helper's own. A host failure is an answer, as the helper's.
    "zvol.resize": async (args) => {
      const zvol = text(args, "zvol");
      const sizeBytes = Number(Reflect.get(args, "sizeBytes"));
      const sizeBytesBefore = await zvolSize(zvol);
      if (sizeBytes === sizeBytesBefore)
        throw new HelperError("NotAllowed", `${zvol} is ${sizeBytes} bytes already.`, { reason: "same-size" });
      try {
        await fileSystem.resizeZvol(zvol, sizeBytes);
      } catch (error) {
        if (!(error instanceof ZfsOperationFailed)) throw error;
        return { ok: false, message: error.message, sizeBytesBefore, sizeBytesAfter: sizeBytesBefore };
      }
      return { ok: true, message: null, sizeBytesBefore, sizeBytesAfter: sizeBytes };
    },
    "zvol.destroy": async (args) => {
      const zvol = text(args, "zvol");
      await zvolSize(zvol);
      const plan = await fileSystem.destroy(zvol, { dryRun: true });
      const outcome = await fileSystem.destroy(zvol, { dryRun: false });
      return outcome.ok
        ? { ok: true, message: null, goes: destroyGoes(outcome.candidates), reclaimBytes: outcome.reclaimBytes }
        : { ok: false, message: outcome.message, goes: destroyGoes(plan.candidates), reclaimBytes: 0 };
    },
    // A confirmation without the helper's target checks; the phrase is the full name, as the helper's.
    "confirmation.issue": async (args) => {
      const target = text(args, "target");
      const operation = text(args, "operation");
      if (operation === "disk.wipe" || operation === "pool.destroy") return prepare.issue(operation, target);
      if (operation === "pool.replaceMirrorDisk") return prepare.issueReplace(target, text(args, "member"), text(args, "busId"));
      if (operation === "partition.clearDestroyedPool") return prepare.issueClear(target, Number(Reflect.get(args, "partition")));
      if (operation === "zvol.resize") {
        const sizeBytesNow = await zvolSize(target);
        const sizeBytesAfter = Number(Reflect.get(args, "sizeBytes"));
        return {
          confirmationId: randomUUID(),
          phrase: target,
          preview: { operation, zvol: target, sizeBytesNow, sizeBytesAfter, bytesLost: Math.max(0, sizeBytesNow - sizeBytesAfter) },
          expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
        };
      }
      if (operation === "zvol.destroy") {
        await zvolSize(target);
        const plan = await fileSystem.destroy(target, { dryRun: true });
        return {
          confirmationId: randomUUID(),
          phrase: target,
          preview: { operation, zvol: target, snapshots: destroyGoes(plan.candidates).snapshots, reclaimBytes: plan.reclaimBytes },
          expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
        };
      }
      const plan = await fileSystem.destroy(target, { dryRun: true });
      if (!plan.ok) throw new HelperError("CommandFailed", plan.message ?? `${target} can't be destroyed.`);
      return {
        confirmationId: randomUUID(),
        phrase: target,
        preview: { operation: "dataset.destroy", dataset: target, goes: destroyGoes(plan.candidates), reclaimBytes: plan.reclaimBytes },
        expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      };
    },
    "zfs.listSnapshots": async (args) => ({ snapshots: await zfs.listSnapshots(text(args, "pool")) }),
    "zfs.listHolds": async (args) => ({ holds: await zfs.listHolds(text(args, "dataset"), text(args, "name")) }),
    "zfs.snapshot": async (args) => {
      const label: unknown = Reflect.get(args, "label");
      await zfs.createSnapshot(text(args, "dataset"), text(args, "name"), typeof label === "string" ? { label } : undefined);
      return {};
    },
    "zfs.hold": async (args) => zfs.hold(text(args, "dataset"), text(args, "name")).then(() => ({})),
    "zfs.release": async (args) => zfs.release(text(args, "dataset"), text(args, "name")).then(() => ({})),
    "zfs.destroySnapshots": async (args) => {
      const targets: unknown = Reflect.get(args, "targets");
      const asked = Array.isArray(targets)
        ? targets.map((target: object) => ({ dataset: text(target, "dataset"), name: text(target, "name") }))
        : [];
      const { results, totalReclaimBytes } = await zfs.destroySnapshots(asked, { dryRun: Reflect.get(args, "dryRun") === true });
      return { results: results.map((result) => ({ ...result, candidates: [...result.candidates] })), totalReclaimBytes };
    },
    // Not real encryption: enough for a test to see the helper sealed the password for this share.
    "secrets.encrypt": (args) => Promise.resolve({ ciphertext: `sealed:${text(args, "shareId")}` }),
  };
  const calls: string[] = [];
  const failures = new Map<string, Error[]>();
  const holds = new Map<string, Promise<void>>();
  let unavailable = false;

  return {
    calls,
    callsTo: (operation) => calls.filter((call) => call.startsWith(`${operation} `)),
    failNext(operation, error) {
      failures.set(operation, [...(failures.get(operation) ?? []), error]);
    },
    hold(operation) {
      let release: () => void = noop;
      holds.set(
        operation,
        new Promise<void>((resolve) => {
          release = () => {
            holds.delete(operation);
            resolve();
          };
        }),
      );
      return release;
    },
    setUnavailable(value) {
      unavailable = value;
    },
    setScan(pool, scan) {
      scans.set(pool, scan);
    },
    setLayout: prepare.setLayout,
    refuseDisk: prepare.refuseDisk,
    hostFailsNext: prepare.hostFailsNext,
    restart: prepare.restart,
    isBeingPrepared: prepare.isBeingPrepared,
    knowStoredDisks: prepare.knowStoredDisks,
    setDestroyedLabel: prepare.setDestroyedLabel,
    async call(operation, args) {
      calls.push(`${operation} ${JSON.stringify(args)}`);
      if (unavailable) throw new HelperUnavailable("The helper is down.");
      const failure = failures.get(operation)?.shift();
      if (failure !== undefined) throw failure;
      await holds.get(operation);
      const handler = handlers[operation];
      if (handler === undefined) throw new HelperError("UnknownOperation", operation);
      try {
        // The handlers return what each operation's result schema says; the real client checks it, this one trusts the ports.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        return (await handler(args)) as never;
      } catch (error) {
        throw asHelperError(error);
      }
    },
    startRsync: unsupported,
    attachRsync: unsupported,
    listFiles: unsupported,
    readFile: unsupported,
  };
}

/** A destroy's candidates by kind, each list sorted, as the helper answers them. */
function destroyGoes(candidates: readonly DestroyCandidate[]): { datasets: string[]; zvols: string[]; snapshots: string[] } {
  const named = (type: DestroyCandidate["type"]) =>
    candidates
      .filter((candidate) => candidate.type === type)
      .map((candidate) => candidate.name)
      .toSorted();
  return { datasets: named("filesystem"), zvols: named("zvol"), snapshots: named("snapshot") };
}

function propertyChanges(args: object, key: string): DatasetPropertyChanges | undefined {
  const changes: unknown = Reflect.get(args, key);
  return typeof changes === "object" && changes !== null ? changes : undefined;
}

const poolOf = (dataset: string): string => dataset.split("/")[0] ?? dataset;

function asHelperError(error: unknown): unknown {
  if (error instanceof InvalidZvolSize) return new HelperError("NotAllowed", error.message, { reason: "invalid-size" });
  if (error instanceof PoolInUseElsewhere) return new HelperError("PoolInUseElsewhere", error.message);
  if (error instanceof UsbDeviceAbsent) return new HelperError("NotFound", error.message);
  if (error instanceof InvalidDatasetProperty) {
    const property = datasetPropertyNameSchema.safeParse(error.property);
    return new HelperError("NotAllowed", error.message, {
      reason: "property-not-applicable",
      ...(property.success ? { property: property.data } : {}),
    });
  }
  if (error instanceof ZfsOperationFailed) {
    // The helper refuses a write to a read-only pool before ZFS does (devices 0012).
    if (error.reason === "read-only") return new HelperError("NotAllowed", error.message, { reason: "pool-read-only" });
    // As the helper maps ZFS's reasons.
    const code = error.reason === "busy" ? "Busy" : error.reason === "not-found" ? "NotFound" : "CommandFailed";
    return new HelperError(code, error.message);
  }
  return error;
}

const MiB = 1024 * 1024;
const GPT_OVERHEAD_BYTES = MiB + 33 * 512;
/** The GPT type of a ZFS partition, as `zpool create` and `disk.writePartitionTable` write it. */
const ZFS_TYPE_GUID = "6A898CC3-1DD2-11B2-99A6-080020736631";

/** The helper's refusal with its reason. */
function refuse(reason: HelperErrorReason, message: string): never {
  throw new HelperError("NotAllowed", message, { reason });
}

/** A disk with no table, partition or signature. */
function emptyLayout(sizeBytes: number): HostDiskLayout {
  return { sizeBytes, logicalSectorBytes: 512, tableType: null, partitions: [], freeSpaces: [], signatures: [] };
}

/** No USB disk is a stored Disk until a test says which are (`knowStoredDisks`). */
const storedNone = (): boolean => false;

const confirmationExpiry = (): string => new Date(Date.now() + 5 * 60_000).toISOString();

/**
 * Prepare a disk's operations as the helper answers them (platform 0016), on the fake ports: the disks being prepared
 * and the pools created on them live here, as in the helper's memory. A created pool is seeded on the fake ZFS host,
 * imported; a destroyed or wiped one is hidden from the pool lists, as the fake host can't remove a pool.
 */
function preparationState(usb: FakeUsbPort, zfsHost: FakeZfsHost, devices: FakeDiskPreparation | null) {
  const { fileSystem } = zfsHost;
  let isStored: (device: UsbDevice) => boolean = storedNone;
  const seededDevices = new Set<string>();
  const layouts = new Map<string, HostDiskLayout>();
  const beingPrepared = new Set<string>();
  const created = new Map<string, CreatedPool[]>();
  const refusals = new Map<string, { readonly reason: "target-in-use" | "target-system"; readonly message: string }>();
  const hostFailures = new Map<string, string[]>();
  const hidden = new Set<string>();

  const visible = <Pool extends { readonly guid: string }>(pools: readonly Pool[]): Pool[] =>
    pools.filter((pool) => !hidden.has(pool.guid));
  const hostFailure = (operation: string): string | undefined => hostFailures.get(operation)?.shift();

  /** An imported pool no preparation created: an added Pool's (devices 0011). */
  const importedNamed = async (name: string) => {
    const pool = visible(await fileSystem.listImportedPools()).find((candidate) => candidate.name === name);
    if (pool === undefined) throw new HelperError("NotFound", `Pool ${name} is not imported.`);
    return pool;
  };

  const device = async (busId: string) => {
    const listed = (await usb.listDisks()).find((candidate) => candidate.busId === busId);
    const disk = listed?.blockDevices[0];
    if (listed === undefined || disk === undefined) throw new HelperError("NotFound", `USB device ${busId} has no block device.`);
    return { ...listed, disk };
  };

  const poolsOn = async (disk: string) => {
    const imported = visible(await fileSystem.listImportedPools()).filter((pool) => pool.devices.includes(disk));
    const importable = visible(await fileSystem.listImportablePools()).filter((pool) => pool.devices.includes(disk));
    return { imported, importable };
  };

  /** The disk's layout: seeded, or a ZFS member per pool on it (partition 1 and 9 for a whole disk), else empty. */
  const layoutOf = async (busId: string): Promise<HostDiskLayout> => {
    const seeded = layouts.get(busId);
    if (seeded !== undefined) return seeded;
    const { disk, sizeBytes } = await device(busId);
    const { imported, importable } = await poolsOn(disk);
    const partitions: HostPartition[] = [...imported, ...importable].flatMap((pool) =>
      pool.members
        .filter((member) => member.disk === disk)
        .map((member) => ({
          number: member.partitionNumber ?? 1,
          uuid: member.partitionUuid ?? randomUUID(),
          typeGuid: ZFS_TYPE_GUID,
          startBytes: (member.partitionNumber ?? 1) * MiB,
          sizeBytes: 0,
          fileSystem: "zfs_member",
          label: pool.name,
        })),
    );
    if (partitions.length === 0) return emptyLayout(sizeBytes ?? 0);
    return {
      ...emptyLayout(sizeBytes ?? 0),
      tableType: "gpt",
      partitions,
      signatures: [
        { device: disk, type: "gpt" },
        ...partitions.map((partition) => ({ device: `${disk}${String(partition.number)}`, type: "zfs_member" })),
      ],
    };
  };

  /** The helper's target checks of a disk: the seeded refusal, then any imported pool on it the preparation didn't create. */
  const checkDisk = async (busId: string, options: { readonly createdAllowed: boolean; readonly storedAllowed?: boolean }) => {
    const refusal = refusals.get(busId);
    if (refusal !== undefined) throw new HelperError("NotAllowed", refusal.message, { reason: refusal.reason });
    const listed = await device(busId);
    // A stored Disk can be read, whatever holds it (helper spec, disk.readLayout).
    if (options.storedAllowed === true && isStored(listed)) return listed;
    const own = created.get(busId) ?? [];
    const holding = (await poolsOn(listed.disk)).imported.filter(
      (pool) => !(options.createdAllowed && own.some((createdPool) => createdPool.guid === pool.guid)),
    );
    const [first] = holding;
    if (first !== undefined) {
      throw new HelperError("NotAllowed", `${listed.disk} is a device of imported pool ${first.name}.`, { reason: "target-in-use" });
    }
    return listed;
  };

  const requirePrepared = (busId: string): void => {
    if (!beingPrepared.has(busId))
      throw new HelperError("NotAllowed", `USB disk ${busId} is not being prepared.`, { reason: "target-in-use" });
  };

  /**
   * The pool, the member and the new device of an attach or a replace: the pool imported, the disk being prepared and
   * still empty, seeded on the fake disks as an empty disk of its USB size.
   */
  const mirrorTarget = async (args: object) => {
    const pool = (await importedNamed(text(args, "pool"))).name;
    const target: unknown = Reflect.get(args, "device");
    const busId = typeof target === "object" && target !== null ? text(target, "busId") : "";
    requirePrepared(busId);
    const layout = await layoutOf(busId);
    if (layout.tableType !== null || layout.signatures.length > 0) {
      throw new HelperError("NotAllowed", `USB disk ${busId} has a signature.`, { reason: "target-in-use" });
    }
    if (devices === null) throw new HelperError("UnknownOperation", "The fake ZFS host has no disks to attach.");
    const listed = await device(busId);
    if (!seededDevices.has(listed.disk)) {
      seededDevices.add(listed.disk);
      devices.addDisk({ name: listed.disk, sizeBytes: listed.sizeBytes ?? 1_000_000_000_000 });
    }
    return { pool, member: text(args, "member"), ref: fakeWholeDiskRef(listed.disk) };
  };

  const wipeGoes = async (busId: string) => {
    const layout = await layoutOf(busId);
    const { disk } = await device(busId);
    const { imported, importable } = await poolsOn(disk);
    return {
      partitions: layout.partitions.map((partition) => ({
        number: partition.number,
        sizeBytes: partition.sizeBytes,
        fileSystem: partition.fileSystem,
      })),
      pools: [...new Set([...imported, ...importable].map((pool) => pool.name))].toSorted(),
    };
  };

  /** The destroyed pools' labels on each disk's Partitions, by bus id and Partition number (`setDestroyedLabel`). */
  const destroyedLabels = new Map<string, Map<number, DestroyedPool>>();
  const destroyedLabelOf = (busId: string, partition: number): DestroyedPool | undefined => destroyedLabels.get(busId)?.get(partition);

  /** Why the stored Disk offers no space at all (platform 0017): no GPT, or a Pool on its Whole disk. */
  const diskBlockOf = async (layout: HostDiskLayout, disk: string): Promise<"wrong-table" | "whole-disk-pool" | null> => {
    if (layout.tableType !== "gpt") return "wrong-table";
    const { imported, importable } = await poolsOn(disk);
    const whole = [...imported, ...importable].some((pool) => pool.members.some((member) => member.disk === disk && member.wholeDisk));
    return whole ? "whole-disk-pool" : null;
  };

  /**
   * The helper's guard "a stored Disk to add a pool to" (platform 0017): the seeded refusal, a stored Disk, then for a
   * write nothing imported on it, a GPT and no Whole-disk Pool.
   */
  const storedGuard = async (busId: string, options: { readonly write: boolean }) => {
    const refusal = refusals.get(busId);
    if (refusal !== undefined) refuse(refusal.reason, refusal.message);
    const listed = await device(busId);
    if (!isStored(listed)) refuse("not-stored", `USB disk ${busId} is not a stored Disk.`);
    const layout = await layoutOf(busId);
    if (!options.write) return { listed, layout };
    const [holding] = (await poolsOn(listed.disk)).imported;
    if (holding !== undefined) refuse("target-in-use", `${listed.disk} is a device of imported pool ${holding.name}.`);
    const block = await diskBlockOf(layout, listed.disk);
    if (block !== null) refuse(block, `USB disk ${busId} can't take a new pool: ${block}.`);
    return { listed, layout };
  };

  /** What each space holds for Add a pool, as the helper reads it: free space, then each Partition, by start. */
  const poolSpacesOf = async (busId: string, layout: HostDiskLayout): Promise<HostPoolSpace[]> => {
    const { disk } = await device(busId);
    const { imported, importable } = await poolsOn(disk);
    const known = new Set([...imported, ...importable].map((pool) => pool.guid));
    const free = layout.freeSpaces.map((space) => ({ start: space.startBytes, space: { kind: "free-space" as const, ...space } }));
    const partitions = layout.partitions.map((partition): { start: number; space: HostPoolSpace } => {
      const { number, sizeBytes } = partition;
      const destroyed = destroyedLabelOf(busId, number);
      const space: HostPoolSpace =
        destroyed !== undefined
          ? known.has(destroyed.guid)
            ? { kind: "refused-partition", number, sizeBytes, reason: "known-pool", found: destroyed.name }
            : { kind: "destroyed-pool", number, sizeBytes, oldPool: destroyed }
          : partition.fileSystem === null
            ? { kind: "empty-partition", number, sizeBytes }
            : partition.fileSystem === "zfs_member"
              ? { kind: "refused-partition", number, sizeBytes, reason: "pool-label", found: partition.label }
              : { kind: "refused-partition", number, sizeBytes, reason: "file-system", found: partition.fileSystem };
      return { start: partition.startBytes, space };
    });
    return [...free, ...partitions].toSorted((a, b) => a.start - b.start).map((entry) => entry.space);
  };

  /** `pool.create` with `storedDisk` (platform 0017): on an empty Partition of a stored Disk, never its Whole disk. */
  const createOnStoredDisk = async (name: string, busId: string, number: number) => {
    const { listed, layout } = await storedGuard(busId, { write: true });
    const onPartition = layout.partitions.find((candidate) => candidate.number === number);
    if (onPartition === undefined || onPartition.fileSystem !== null || destroyedLabelOf(busId, number) !== undefined) {
      refuse("partition-not-free", `Partition ${String(number)} of ${listed.disk} is missing or not empty.`);
    }
    const pools = [...(await fileSystem.listImportedPools()), ...(await fileSystem.listImportablePools())];
    if (visible(pools).some((pool) => pool.name === name)) refuse("name-taken", `A pool named ${name} is already on this host.`);
    const failure = hostFailure("pool.create");
    if (failure !== undefined) throw new HelperError("CommandFailed", failure);
    const uuid = onPartition?.uuid ?? randomUUID();
    const member = {
      vdevGuid: String(Math.floor(Math.random() * 1e15)),
      disk: listed.disk,
      partitionUuid: uuid,
      partitionNumber: number,
      wholeDisk: false,
    };
    const guid = zfsHost.addPool({ name, imported: true, devices: [listed.disk], members: [member], layout: "single" });
    layouts.set(busId, {
      ...layout,
      partitions: layout.partitions.map((candidate) =>
        candidate.number === number ? { ...candidate, fileSystem: "zfs_member", label: name } : candidate,
      ),
    });
    return { pool: (await fileSystem.listImportedPools()).find((candidate) => candidate.guid === guid) };
  };

  const handlers: Record<string, Handler> = {
    "disk.readLayout": async (args) => {
      const busId = text(args, "busId");
      await checkDisk(busId, { createdAllowed: true, storedAllowed: true });
      return { layout: await layoutOf(busId), beingPrepared: beingPrepared.has(busId), createdPools: [...(created.get(busId) ?? [])] };
    },
    "disk.readPoolSpaces": async (args) => {
      const busId = text(args, "busId");
      const { listed, layout } = await storedGuard(busId, { write: false });
      const blocked = await diskBlockOf(layout, listed.disk);
      return { layout, blocked, spaces: blocked === null ? await poolSpacesOf(busId, layout) : [] };
    },
    // As the helper's guard and space checks; a host failure is `CommandFailed`.
    "disk.addPartition": async (args) => {
      const busId = text(args, "busId");
      const { listed, layout } = await storedGuard(busId, { write: true });
      const startBytes = Number(Reflect.get(args, "startBytes"));
      const asked: unknown = Reflect.get(args, "sizeBytes");
      const free = layout.freeSpaces.find((space) => space.startBytes === startBytes);
      if (free === undefined) return refuse("space-not-free", `Nothing is free at byte ${String(startBytes)} of ${listed.disk}.`);
      const sizeBytes = asked === "rest" ? free.sizeBytes : Number(asked);
      if (sizeBytes % MiB !== 0 || sizeBytes < 64 * MiB) refuse("space-too-small", "A new partition takes whole MiB, at least 64 MiB.");
      if (sizeBytes > free.sizeBytes) refuse("space-not-free", "The partition doesn't fit the free space.");
      const failure = hostFailure("disk.addPartition");
      if (failure !== undefined) throw new HelperError("CommandFailed", failure);
      const taken = new Set(layout.partitions.map((partition) => partition.number));
      let number = 1;
      while (taken.has(number)) number++;
      const partition: HostPartition = {
        number,
        uuid: randomUUID(),
        typeGuid: ZFS_TYPE_GUID,
        startBytes,
        sizeBytes,
        fileSystem: null,
        label: null,
      };
      const left = free.sizeBytes - sizeBytes;
      layouts.set(busId, {
        ...layout,
        partitions: [...layout.partitions, partition],
        freeSpaces: layout.freeSpaces.flatMap((space) =>
          space !== free ? [space] : left >= 64 * MiB ? [{ startBytes: startBytes + sizeBytes, sizeBytes: left }] : [],
        ),
      });
      return { partition };
    },
    // No confirmation check, as for `disk.wipe`. Once the command ran, a host failure is an answer.
    "partition.clearDestroyedPool": async (args) => {
      const busId = text(args, "busId");
      const number = Number(Reflect.get(args, "partition"));
      const { layout } = await storedGuard(busId, { write: true });
      const cleared = destroyedLabelOf(busId, number);
      if (cleared === undefined) return refuse("partition-not-free", `Partition ${String(number)} holds no destroyed pool's label.`);
      const failure = hostFailure("partition.clearDestroyedPool");
      if (failure !== undefined) return { ok: false, message: failure, cleared };
      destroyedLabels.get(busId)?.delete(number);
      layouts.set(busId, {
        ...layout,
        partitions: layout.partitions.map((partition) =>
          partition.number === number ? { ...partition, fileSystem: null, label: null } : partition,
        ),
      });
      return { ok: true, message: null, cleared };
    },
    // No guards beyond the disk being prepared, as `startTestHelper` runs the helper's own; ZFS's refusals are the fake host's.
    "pool.attachMirrorDisk": async (args) => {
      const { pool, member, ref } = await mirrorTarget(args);
      return fileSystem.attachMirrorDevice(pool, member, ref);
    },
    // No confirmation check, as for `disk.wipe`. Once the command ran, a host failure is an answer.
    "pool.replaceMirrorDisk": async (args) => {
      const { pool, member, ref } = await mirrorTarget(args);
      const failure = hostFailure("pool.replaceMirrorDisk");
      if (failure !== undefined) return { ok: false, message: failure, vdevGuid: null };
      try {
        const { vdevGuid } = await fileSystem.replaceMirrorDevice(pool, member, ref);
        return { ok: true, message: null, vdevGuid };
      } catch (error) {
        if (!(error instanceof ZfsOperationFailed)) throw error;
        return { ok: false, message: error.message, vdevGuid: null };
      }
    },
    // No confirmation check: tests refuse one with `failNext`. A host failure is an answer, as the helper's.
    "disk.wipe": async (args) => {
      const busId = text(args, "busId");
      const listed = await checkDisk(busId, { createdAllowed: false });
      const goes = await wipeGoes(busId);
      const disk = { busId, fingerprint: listed.fingerprint, model: listed.model, sizeBytes: listed.sizeBytes };
      const failure = hostFailure("disk.wipe");
      if (failure !== undefined) return { ok: false, message: failure, disk, goes };
      const { importable } = await poolsOn(listed.disk);
      for (const pool of importable) hidden.add(pool.guid);
      layouts.set(busId, emptyLayout(listed.sizeBytes ?? 0));
      beingPrepared.add(busId);
      created.set(busId, []);
      return { ok: true, message: null, disk, goes };
    },
    "disk.writePartitionTable": async (args) => {
      const busId = text(args, "busId");
      requirePrepared(busId);
      const layout = await layoutOf(busId);
      if (layout.tableType !== null || layout.signatures.length > 0) {
        throw new HelperError("NotAllowed", `USB disk ${busId} has a signature.`, { reason: "target-in-use" });
      }
      const failure = hostFailure("disk.writePartitionTable");
      if (failure !== undefined) throw new HelperError("CommandFailed", failure);
      const sizes: unknown = Reflect.get(args, "partitions");
      const asked = Array.isArray(sizes) ? sizes.map((size: object) => Reflect.get(size, "sizeBytes")) : [];
      const usable = Math.floor((layout.sizeBytes - GPT_OVERHEAD_BYTES) / MiB) * MiB;
      const fixed = asked.reduce((sum: number, size) => sum + (typeof size === "number" ? size : 0), 0);
      let startBytes = MiB;
      const partitions: HostPartition[] = asked.map((size, index) => {
        const sizeBytes = typeof size === "number" ? size : usable - fixed;
        const partition = {
          number: index + 1,
          uuid: randomUUID(),
          typeGuid: ZFS_TYPE_GUID,
          startBytes,
          sizeBytes,
          fileSystem: null,
          label: null,
        };
        startBytes += sizeBytes;
        return partition;
      });
      layouts.set(busId, { ...layout, tableType: "gpt", partitions, signatures: [] });
      return { partitions };
    },
    "pool.create": async (args) => {
      const name = text(args, "name");
      const target: unknown = Reflect.get(args, "device");
      const busId = typeof target === "object" && target !== null ? text(target, "busId") : "";
      const partition: unknown = typeof target === "object" && target !== null ? Reflect.get(target, "partition") : undefined;
      if (Reflect.get(args, "storedDisk") === true) return createOnStoredDisk(name, busId, Number(partition));
      requirePrepared(busId);
      const pools = [...(await fileSystem.listImportedPools()), ...(await fileSystem.listImportablePools())];
      if (visible(pools).some((pool) => pool.name === name)) {
        throw new HelperError("NotAllowed", `A pool named ${name} is already on this host.`, { reason: "name-taken" });
      }
      const failure = hostFailure("pool.create");
      if (failure !== undefined) throw new HelperError("CommandFailed", failure);
      const { disk } = await device(busId);
      const layout = await layoutOf(busId);
      const whole = partition === "whole";
      const number = whole ? 1 : Number(partition);
      const onPartition = layout.partitions.find((candidate) => candidate.number === number);
      if (whole && (layout.tableType !== null || layout.signatures.length > 0)) {
        throw new HelperError("NotAllowed", `${disk} has a partition table or a signature already.`, { reason: "target-in-use" });
      }
      if (!whole && (onPartition === undefined || onPartition.fileSystem !== null)) {
        throw new HelperError("NotAllowed", `Partition ${String(number)} of ${disk} is missing or has a signature.`, {
          reason: "target-in-use",
        });
      }
      const member = {
        vdevGuid: String(Math.floor(Math.random() * 1e15)),
        disk,
        partitionUuid: whole ? null : (onPartition?.uuid ?? null),
        partitionNumber: whole ? null : number,
        wholeDisk: whole,
      };
      const guid = zfsHost.addPool({ name, imported: true, devices: [disk], members: [member], layout: "single" });
      const zfsPartition = (number_: number, sizeBytes: number, uuid: string): HostPartition => ({
        number: number_,
        uuid,
        typeGuid: ZFS_TYPE_GUID,
        startBytes: number_ === 9 ? layout.sizeBytes - 8 * MiB : MiB,
        sizeBytes,
        fileSystem: "zfs_member",
        label: name,
      });
      const partitions = whole
        ? [
            zfsPartition(1, layout.sizeBytes - 8 * MiB, randomUUID()),
            { ...zfsPartition(9, 8 * MiB, randomUUID()), fileSystem: null, label: null },
          ]
        : layout.partitions.map((candidate) =>
            candidate.number === number ? zfsPartition(number, candidate.sizeBytes, candidate.uuid) : candidate,
          );
      layouts.set(busId, { ...layout, tableType: "gpt", partitions, signatures: [{ device: disk, type: "gpt" }] });
      created.set(busId, [...(created.get(busId) ?? []), { name, guid }]);
      const pool = (await fileSystem.listImportedPools()).find((candidate) => candidate.guid === guid);
      return { pool };
    },
    // No confirmation check, as for `disk.wipe`. A pool created here, or any other imported one, as an added Pool is
    // (devices 0011); the helper's system-pool refusal is `refuseDisk`'s.
    "pool.destroy": async (args) => {
      const name = text(args, "pool");
      const owner = [...created.entries()].find(([, pools]) => pools.some((pool) => pool.name === name));
      const pool = owner?.[1].find((candidate) => candidate.name === name) ?? (await importedNamed(name));
      const failure = hostFailure("pool.destroy");
      if (failure !== undefined) return { ok: false, message: failure, guid: pool.guid };
      if (owner === undefined) {
        await fileSystem.exportPool(name);
        hidden.add(pool.guid);
        return { ok: true, message: null, guid: pool.guid };
      }
      const wholeDisk = (await fileSystem.listImportedPools()).some(
        (candidate) => candidate.guid === pool.guid && candidate.members.some((member) => member.wholeDisk),
      );
      await fileSystem.exportPool(name);
      hidden.add(pool.guid);
      const [busId, pools] = owner;
      created.set(
        busId,
        pools.filter((candidate) => candidate.guid !== pool.guid),
      );
      // As the helper backs a pool out: its labels cleared, and the table ZFS wrote for a Whole disk wiped.
      const layout = layouts.get(busId);
      if (layout !== undefined && wholeDisk) {
        layouts.set(busId, emptyLayout(layout.sizeBytes));
      } else if (layout !== undefined) {
        layouts.set(busId, {
          ...layout,
          partitions: layout.partitions.map((partition) =>
            partition.label === name ? { ...partition, fileSystem: null, label: null } : partition,
          ),
        });
      }
      return { ok: true, message: null, guid: pool.guid };
    },
  };

  return {
    handlers,
    visible,
    async issue(operation: "disk.wipe" | "pool.destroy", target: string) {
      if (operation === "disk.wipe") {
        const listed = await checkDisk(target, { createdAllowed: false });
        const product = listed.model ?? listed.product;
        return {
          confirmationId: randomUUID(),
          phrase: product,
          preview: {
            operation,
            busId: target,
            fingerprint: listed.fingerprint,
            model: listed.model,
            sizeBytes: listed.sizeBytes,
            product,
            goes: await wipeGoes(target),
          },
          expiresAt: confirmationExpiry(),
        };
      }
      const owner = [...created.entries()].find(([, pools]) => pools.some((pool) => pool.name === target));
      const pool = await importedNamed(target);
      const disks = owner === undefined ? pool.devices : await device(owner[0]).then((listed) => [listed.model ?? listed.product]);
      return {
        confirmationId: randomUUID(),
        phrase: target,
        preview: {
          operation,
          pool: target,
          guid: pool.guid,
          sizeBytes: pool.sizeBytes,
          allocatedBytes: pool.allocatedBytes,
          disks,
          datasets: 0,
          zvols: 0,
          snapshots: 0,
        },
        expiresAt: confirmationExpiry(),
      };
    },
    /** `pool.replaceMirrorDisk`'s confirmation: the pool's name, the side that leaves and the disk taking its place. */
    async issueReplace(target: string, member: string, busId: string) {
      const pool = await importedNamed(target);
      requirePrepared(busId);
      const listed = await device(busId);
      const leaving = pool.members.find((candidate) => candidate.vdevGuid === member);
      if (leaving === undefined && !pool.absentMembers.includes(member)) {
        throw new HelperError("NotFound", `Pool ${target} has no member ${member}.`);
      }
      return {
        confirmationId: randomUUID(),
        phrase: target,
        preview: {
          operation: "pool.replaceMirrorDisk",
          pool: target,
          guid: pool.guid,
          leaving: { vdevGuid: member, disk: leaving?.disk ?? null },
          newDisk: { busId, fingerprint: listed.fingerprint, model: listed.model, sizeBytes: listed.sizeBytes },
        },
        expiresAt: confirmationExpiry(),
      };
    },
    /** `partition.clearDestroyedPool`'s confirmation: the old pool's name as its label holds it. */
    async issueClear(busId: string, number: number) {
      const { listed, layout } = await storedGuard(busId, { write: false });
      const partition = layout.partitions.find((candidate) => candidate.number === number);
      const oldPool = destroyedLabelOf(busId, number);
      if (partition === undefined || oldPool === undefined) {
        return refuse("partition-not-free", `Partition ${String(number)} holds no destroyed pool's label.`);
      }
      return {
        confirmationId: randomUUID(),
        phrase: oldPool.name,
        preview: {
          operation: "partition.clearDestroyedPool",
          busId,
          fingerprint: listed.fingerprint,
          disk: listed.model ?? listed.product,
          partition: { number, uuid: partition.uuid, sizeBytes: partition.sizeBytes },
          oldPool,
        },
        expiresAt: confirmationExpiry(),
      };
    },
    setDestroyedLabel: (busId: string, partition: number, oldPool: DestroyedPool): void => {
      const labels = destroyedLabels.get(busId) ?? new Map<number, DestroyedPool>();
      labels.set(partition, oldPool);
      destroyedLabels.set(busId, labels);
    },
    knowStoredDisks: (check: typeof isStored): void => {
      isStored = check;
    },
    setLayout: (busId: string, layout: Partial<HostDiskLayout>): void => {
      layouts.set(busId, { ...emptyLayout(1_000_000_000_000), ...layout });
    },
    refuseDisk: (busId: string, refusal: { readonly reason: "target-in-use" | "target-system"; readonly message: string } | null): void => {
      if (refusal === null) refusals.delete(busId);
      else refusals.set(busId, refusal);
    },
    hostFailsNext: (operation: string, message: string): void => {
      hostFailures.set(operation, [...(hostFailures.get(operation) ?? []), message]);
    },
    restart: (): void => {
      beingPrepared.clear();
      created.clear();
    },
    isBeingPrepared: (busId: string) => beingPrepared.has(busId),
  };
}
