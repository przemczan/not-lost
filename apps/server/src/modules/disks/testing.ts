import { datasetPropertyNameSchema, type HostPoolScan, type HostPoolStatus } from "@notlost/contracts";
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
import type { FakeUsbPort, FakeZfsHost } from "@notlost/host/fakes";
import { HelperError, HelperUnavailable, type HelperClient } from "../../helper/index.ts";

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
}

export function createFakeHelperClient(ports: FakeHelperPorts): FakeHelperClient {
  const { usb, zfsHost, smart } = ports;
  const { fileSystem, zfs } = zfsHost;
  const scans = new Map<string, HostPoolScan | null>();
  const importedNamed = async (name: string) => {
    const pool = (await fileSystem.listImportedPools()).find((candidate) => candidate.name === name);
    if (pool === undefined) throw new HelperError("NotFound", `Pool ${name} is not imported.`);
    return pool;
  };
  const poolStatus = async (args: object): Promise<{ status: HostPoolStatus }> => {
    const pool = await importedNamed(text(args, "pool"));
    const scan = scans.get(pool.name) ?? null;
    const members = pool.members.map((member) => ({
      vdevGuid: member.vdevGuid,
      device: member.disk,
      state: "online" as const,
      readErrors: 0,
      writeErrors: 0,
      checksumErrors: 0,
    }));
    return { status: { state: "online", members, scan, dataErrors: 0, message: null } };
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
    "pool.listImportable": async () => ({ pools: await fileSystem.listImportablePools() }),
    "pool.listImported": async () => ({ pools: await fileSystem.listImportedPools() }),
    "pool.import": async (args) => fileSystem.importPool(text(args, "guid")).then(() => ({})),
    "pool.importForce": async (args) => fileSystem.importPool(text(args, "guid"), { force: true }).then(() => ({})),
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
    // As the helper maps ZFS's reasons.
    const code = error.reason === "busy" ? "Busy" : error.reason === "not-found" ? "NotFound" : "CommandFailed";
    return new HelperError(code, error.message);
  }
  return error;
}
