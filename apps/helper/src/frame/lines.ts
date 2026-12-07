import type { Socket } from "node:net";
import { HelperFailure } from "../failure.ts";

const NEWLINE = 0x0a;

export interface RequestLimits {
  readonly maxBytes: number;
  readonly deadlineMs: number;
}

/**
 * Reads the one request line. Rejects with `InvalidArguments` when it is too long or the client ends before
 * the newline, and with `TimedOut` when it does not arrive in time. Afterwards the rest of the input is discarded.
 */
export function readRequestLine(socket: Socket, limits: RequestLimits): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let buffered = 0;

    const stop = (): void => {
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("end", onEnd);
      socket.off("close", onEnd);
      // Unread input would reset the connection when it closes and could lose our reply.
      socket.resume();
    };
    const fail = (failure: HelperFailure): void => {
      stop();
      reject(failure);
    };
    const onData = (chunk: Buffer): void => {
      const newline = chunk.indexOf(NEWLINE);
      const lineBytes = buffered + (newline === -1 ? chunk.length : newline);
      if (lineBytes > limits.maxBytes) {
        fail(new HelperFailure("InvalidArguments", `The request is longer than ${limits.maxBytes} bytes.`));
        return;
      }
      if (newline === -1) {
        chunks.push(chunk);
        buffered += chunk.length;
        return;
      }
      chunks.push(chunk.subarray(0, newline));
      stop();
      resolve(Buffer.concat(chunks).toString("utf8"));
    };
    const onEnd = (): void => fail(new HelperFailure("InvalidArguments", "The request ended before its line did."));
    const timer = setTimeout(() => fail(new HelperFailure("TimedOut", "The request did not arrive in time.")), limits.deadlineMs);

    socket.on("data", onData);
    socket.on("end", onEnd);
    socket.on("close", onEnd);
  });
}

/** Writes one reply line and waits for the socket to drain, so a slow client slows the producer. */
export function writeLine(socket: Socket, line: unknown): Promise<void> {
  if (socket.destroyed || !socket.writable) return Promise.resolve();
  return new Promise((resolve) => {
    if (socket.write(`${JSON.stringify(line)}\n`)) {
      resolve();
      return;
    }
    const settle = (): void => {
      socket.off("drain", settle);
      socket.off("close", settle);
      resolve();
    };
    socket.once("drain", settle);
    socket.once("close", settle);
  });
}
