import { HelperError } from "../../helper/index.ts";
import type { Clock } from "../../clock.ts";
import { delay, type DiskTimings } from "./timings.ts";

export const poolKey = (poolId: string): string => `pool:${poolId}`;
export const diskKey = (diskId: string): string => `disk:${diskId}`;

const sorted = (ids: readonly string[]): string[] => [...new Set(ids)].toSorted();

/**
 * The keys an operation on these Pools and Disks holds, in the one order every operation takes them (devices 0007):
 * the Pools by id, then the Disks by id. Two operations that share a Disk or a Pool so never each wait on the other.
 */
export function lockKeys(poolIds: readonly string[], diskIds: readonly string[]): string[] {
  return [...sorted(poolIds).map(poolKey), ...sorted(diskIds).map(diskKey)];
}

/**
 * Runs the operations of one key one at a time, in the order they were asked for; other keys run in parallel
 * (devices 0004). A failed operation does not stop the ones behind it.
 */
export class OperationQueue {
  readonly #tails = new Map<string, Promise<unknown>>();

  run<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.#tails.get(key) ?? Promise.resolve();
    const result = previous.then(operation, operation);
    const tail = result.catch(() => undefined);
    this.#tails.set(key, tail);
    void tail.then(() => {
      if (this.#tails.get(key) === tail) this.#tails.delete(key);
    });
    return result;
  }

  /** Runs the operation once it holds every key, taking them one after the other in the order given (see `lockKeys`). */
  runHolding<T>(keys: readonly string[], operation: () => Promise<T>): Promise<T> {
    const [first, ...rest] = keys;
    if (first === undefined) return operation();
    return this.run(first, () => this.runHolding(rest, operation));
  }
}

/**
 * The helper refuses a second mutating operation on a target with `Busy`, such as one it still runs from before a
 * server restart. Try again with a growing pause until the limit, then give the last `Busy` up.
 */
export function busyRetrier(clock: Clock, timings: DiskTimings): <T>(call: () => Promise<T>) => Promise<T> {
  return async (call) => {
    const startedAt = clock().getTime();
    let pause = timings.busyBackoffStartMs;
    for (;;) {
      try {
        return await call();
      } catch (error) {
        const busy = error instanceof HelperError && error.code === "Busy";
        if (!busy || clock().getTime() - startedAt + pause > timings.busyRetryLimitMs) throw error;
      }
      await delay(pause);
      pause = Math.min(pause * 2, timings.busyBackoffMaxMs);
    }
  };
}
