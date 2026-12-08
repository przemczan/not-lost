/** Runs the work of one Pool one at a time, in the order asked; different Pools don't wait for each other. */
export class PoolMutex {
  readonly #tails = new Map<string, Promise<unknown>>();

  run<T>(poolId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.#tails.get(poolId) ?? Promise.resolve();
    const result = previous.then(work, work);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.#tails.set(poolId, tail);
    void tail.then(() => {
      if (this.#tails.get(poolId) === tail) this.#tails.delete(poolId);
    });
    return result;
  }
}
