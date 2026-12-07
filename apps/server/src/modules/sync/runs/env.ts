import type { DiskDetail } from "@notlost/contracts";
import type { FastifyBaseLogger } from "fastify";
import type { DiskDevices, DiskLeases } from "../../disks/index.ts";

export type TimerHandle = ReturnType<typeof setTimeout>;

/** The timer functions; tests pass their own. */
export interface Timers {
  readonly setTimeout: (callback: () => void, milliseconds: number) => TimerHandle;
  readonly clearTimeout: (handle: TimerHandle) => void;
  readonly setInterval: (callback: () => void, milliseconds: number) => TimerHandle;
  readonly clearInterval: (handle: TimerHandle) => void;
}

/** Looked up at each call, so fake timers installed after the service started still apply. */
export const systemTimers: Timers = {
  setTimeout: (callback, milliseconds) => setTimeout(callback, milliseconds),
  clearTimeout: (handle) => {
    clearTimeout(handle);
  },
  setInterval: (callback, milliseconds) => setInterval(callback, milliseconds),
  clearInterval: (handle) => {
    clearInterval(handle);
  },
};

/** What runs need of the disk devices service. */
export interface RunDisks extends Pick<DiskDevices, "ready" | "ensureAwake"> {
  readonly leases: Pick<DiskLeases, "acquireRun" | "release">;
  get(diskId: string): Pick<DiskDetail, "poolName" | "poolGuid"> | null;
}

export type RunLogger = Pick<FastifyBaseLogger, "warn" | "error">;

export const silentLogger: RunLogger = {
  warn: () => undefined,
  error: () => undefined,
};
