import type { RsyncEvent, RsyncResult, RsyncRun } from "@notlost/host";

/** A run the test holds open: push events, then finish or fail it. */
export function controllableRun() {
  const pending: RsyncEvent[] = [];
  let wake: (() => void) | null = null;
  let closed = false;
  let resolveResult!: (result: RsyncResult) => void;
  let rejectResult!: (error: unknown) => void;
  const result = new Promise<RsyncResult>((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });
  const notify = () => {
    wake?.();
    wake = null;
  };
  const events: AsyncIterable<RsyncEvent> = {
    async *[Symbol.asyncIterator]() {
      for (;;) {
        const next = pending.shift();
        if (next !== undefined) yield next;
        else if (closed) return;
        else await new Promise<void>((resolve) => (wake = resolve));
      }
    },
  };
  let cancelCalls = 0;
  const cancel = () => {
    cancelCalls += 1;
    finish({ exitCode: null, cancelled: true });
  };
  const finish = (partial: Partial<RsyncResult> = {}) => {
    closed = true;
    notify();
    resolveResult({ exitCode: 0, cancelled: false, stats: { filesTransferred: 0, bytesTransferred: 0, filesDeleted: 0 }, ...partial });
  };
  const run: RsyncRun = { events, cancel, result };
  return {
    run,
    cancelCalls: () => cancelCalls,
    finish,
    fail(error: unknown) {
      closed = true;
      notify();
      rejectResult(error);
    },
    emit(text: string) {
      pending.push({ type: "log", kind: "copied", text });
      notify();
    },
  };
}
