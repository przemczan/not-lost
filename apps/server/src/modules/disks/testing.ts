import { PoolInUseElsewhere, UsbDeviceAbsent, ZfsOperationFailed, type SmartPort } from "@notlost/host";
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
    "zpool.listImportable": async () => ({ pools: await fileSystem.listImportablePools() }),
    "zpool.listImported": async () => ({ pools: await fileSystem.listImportedPools() }),
    "zpool.import": async (args) => fileSystem.importPool(text(args, "guid")).then(() => ({})),
    "zpool.importForce": async (args) => fileSystem.importPool(text(args, "guid"), { force: true }).then(() => ({})),
    "zpool.export": async (args) => fileSystem.exportPool(text(args, "pool")).then(() => ({})),
    "zfs.listDatasets": async (args) => ({ datasets: await fileSystem.listDatasets(text(args, "pool")) }),
    "zfs.mount": async (args) => fileSystem.mountDataset(text(args, "dataset")).then(() => ({})),
    "zfs.unmount": async (args) => fileSystem.unmountDataset(text(args, "dataset")).then(() => ({})),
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

function asHelperError(error: unknown): unknown {
  if (error instanceof PoolInUseElsewhere) return new HelperError("PoolInUseElsewhere", error.message);
  if (error instanceof UsbDeviceAbsent) return new HelperError("NotFound", error.message);
  if (error instanceof ZfsOperationFailed) {
    // As the helper maps ZFS's reasons.
    const code = error.reason === "busy" ? "Busy" : error.reason === "not-found" ? "NotFound" : "CommandFailed";
    return new HelperError(code, error.message);
  }
  return error;
}
