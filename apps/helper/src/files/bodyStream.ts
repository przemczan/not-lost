import type { FileHandle } from "node:fs/promises";
import { Readable } from "node:stream";
import { HelperFailure } from "../failure.ts";

export const READ_CHUNK_BYTES = 256 * 1024;
export const DEFAULT_IDLE_TIMEOUT_MS = 60_000;

export interface BodyStreamOptions {
  readonly handle: FileHandle;
  readonly start: number;
  readonly length: number;
  readonly idleTimeoutMs: number;
  /** Runs once when the stream closes for any reason. */
  readonly onClose: () => void;
  readonly signal: AbortSignal;
}

/**
 * Streams exactly `length` bytes from `start`. Destroying it closes the descriptor. It fails with `TimedOut`
 * when the consumer takes nothing for `idleTimeoutMs`: the clock restarts each time the stream is asked for more.
 */
export function createBodyStream(options: BodyStreamOptions): Readable {
  const { handle, idleTimeoutMs, signal } = options;
  let position = options.start;
  let remaining = options.length;
  let timer: NodeJS.Timeout | undefined;

  const armTimer = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => body.destroy(new HelperFailure("TimedOut", "The read was idle for too long.")), idleTimeoutMs);
    timer.unref();
  };
  const onAbort = (): void => {
    body.destroy();
  };

  const body = new Readable({
    highWaterMark: READ_CHUNK_BYTES,
    read() {
      armTimer();
      if (remaining === 0) {
        clearTimeout(timer);
        this.push(null);
        return;
      }
      const buffer = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, remaining));
      handle
        .read(buffer, 0, buffer.length, position)
        .then(({ bytesRead }) => {
          if (bytesRead === 0) {
            this.destroy(new HelperFailure("Internal", "The file got shorter while it was read."));
            return;
          }
          position += bytesRead;
          remaining -= bytesRead;
          this.push(bytesRead === buffer.length ? buffer : buffer.subarray(0, bytesRead));
        })
        .catch((error: unknown) => this.destroy(error instanceof Error ? error : new Error(String(error))));
    },
    destroy(error, callback) {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      options.onClose();
      handle.close().then(
        () => callback(error),
        (closeError: unknown) => callback(error ?? (closeError instanceof Error ? closeError : new Error(String(closeError)))),
      );
    },
  });

  armTimer();
  if (signal.aborted) queueMicrotask(onAbort);
  else signal.addEventListener("abort", onAbort, { once: true });
  return body;
}
