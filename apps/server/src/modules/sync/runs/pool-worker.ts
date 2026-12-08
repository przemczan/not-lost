import type { RunLogger } from "./env.ts";

/** The next piece of work of a Pool, or undefined when there is none. */
export type NextWork = () => (() => Promise<void>) | undefined;

/**
 * Works through one Pool's runs one at a time (sync 0003, 0008). It asks for the next run each time, so the rows stay the
 * truth: a run queued or cancelled meanwhile is seen at the next turn.
 */
export class PoolWorker {
  readonly #next: NextWork;
  readonly #logger: RunLogger;
  #draining = false;
  #idle: Promise<void> = Promise.resolve();

  constructor(next: NextWork, logger: RunLogger) {
    this.#next = next;
    this.#logger = logger;
  }

  /** Starts working unless it already is. */
  wake(): void {
    if (this.#draining) return;
    this.#draining = true;
    this.#idle = this.#drain();
  }

  /** Resolves when the worker has nothing left to do. */
  get idle(): Promise<void> {
    return this.#idle;
  }

  async #drain(): Promise<void> {
    try {
      for (let work = this.#next(); work !== undefined; work = this.#next()) await work();
    } catch (error) {
      // Work fails its own run; reaching here means the database itself failed, so don't spin on the same row.
      this.#logger.error({ err: error }, "A pool's run queue stopped");
    } finally {
      this.#draining = false;
    }
  }
}
