import { HelperError } from "../../helper/index.ts";
import type { Clock } from "../../clock.ts";
import { delay, type DiskTimings } from "./timings.ts";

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
