/** Failure injection for the fakes: the next call of an operation throws the queued error. */
export class FailureInjector {
  private readonly queued = new Map<string, Error[]>();

  failNext(operation: string, error: Error): void {
    this.queued.set(operation, [...(this.queued.get(operation) ?? []), error]);
  }

  check(operation: string): void {
    const error = this.queued.get(operation)?.shift();
    if (error) throw error;
  }
}
