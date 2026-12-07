import type { TimerHandle, Timers } from "../runs/env.ts";

/** Timers the test fires by hand; the scheduler only ever has one set. */
export class ManualTimers implements Timers {
  readonly #pending = new Map<TimerHandle, { readonly callback: () => void; readonly milliseconds: number }>();
  #waiters: ((milliseconds: number) => void)[] = [];

  readonly setTimeout = (callback: () => void, milliseconds: number): TimerHandle => {
    // A real handle, cleared at once, serves as this timer's identity; the test fires the callback.
    const handle = globalThis.setTimeout(() => undefined, 0);
    globalThis.clearTimeout(handle);
    this.#pending.set(handle, { callback, milliseconds });
    for (const waiter of this.#waiters.splice(0)) waiter(milliseconds);
    return handle;
  };

  readonly clearTimeout = (handle: TimerHandle): void => {
    this.#pending.delete(handle);
  };

  readonly setInterval = (): TimerHandle => {
    throw new Error("The scheduler sets no interval.");
  };

  readonly clearInterval = (): void => undefined;

  /** The delays of the timers set now. */
  get delays(): number[] {
    return [...this.#pending.values()].map((timer) => timer.milliseconds);
  }

  /** Resolves with the delay of the next timer set: the scheduler sets one after each pass. */
  nextArm(): Promise<number> {
    return new Promise((resolve) => this.#waiters.push(resolve));
  }

  /** Fires the timer set now and resolves when the scheduler set the next, with its delay. */
  fire(): Promise<number> {
    const [entry] = this.#pending;
    if (entry === undefined) throw new Error("No timer is set.");
    const [handle, timer] = entry;
    this.#pending.delete(handle);
    const armed = this.nextArm();
    timer.callback();
    return armed;
  }
}
