/** Runs the work of one disk one at a time, in the order asked; different disks don't wait for each other. */
export class DiskMutex {
  readonly #tails = new Map<string, Promise<unknown>>();

  run<T>(diskId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.#tails.get(diskId) ?? Promise.resolve();
    const result = previous.then(work, work);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.#tails.set(diskId, tail);
    void tail.then(() => {
      if (this.#tails.get(diskId) === tail) this.#tails.delete(diskId);
    });
    return result;
  }
}
