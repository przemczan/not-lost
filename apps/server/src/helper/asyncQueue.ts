/** A queue a producer pushes into and one consumer iterates; `fail` makes the iteration throw after what was pushed. */
export class AsyncQueue<Item> implements AsyncIterable<Item> {
  private readonly items: Item[] = [];
  private waiting: (() => void) | undefined;
  private finished = false;
  private failure: { readonly error: unknown } | undefined;

  push(item: Item): void {
    this.items.push(item);
    this.wake();
  }

  close(): void {
    this.finished = true;
    this.wake();
  }

  fail(error: unknown): void {
    this.failure = { error };
    this.finished = true;
    this.wake();
  }

  private wake(): void {
    this.waiting?.();
    this.waiting = undefined;
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<Item, void> {
    for (;;) {
      const next = this.items.shift();
      if (next !== undefined) {
        yield next;
        continue;
      }
      if (this.failure !== undefined) throw this.failure.error;
      if (this.finished) return;
      await new Promise<void>((resolve) => {
        this.waiting = resolve;
      });
    }
  }
}
