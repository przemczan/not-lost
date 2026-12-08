import { connect, type Socket } from "node:net";
import { Readable } from "node:stream";
import { replyLineSchema, type ReplyLine } from "@notlost/contracts";
import { HelperError, HelperUnavailable } from "./errors.ts";

export interface ConnectionOptions {
  readonly connectTimeoutMs: number;
  /** How long the helper may stay silent before the next reply line. */
  readonly replyTimeoutMs: number;
  readonly signal?: AbortSignal | undefined;
}

const UNAVAILABLE_CODES = new Set(["ENOENT", "ECONNREFUSED", "EACCES", "EPERM", "ECONNRESET", "EPIPE"]);

function toUnavailable(error: unknown): Error {
  const code = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : undefined;
  if (code !== undefined && UNAVAILABLE_CODES.has(code))
    return new HelperUnavailable(`The helper cannot be reached (${code}).`, { cause: error });
  return error instanceof Error ? error : new HelperUnavailable("The helper connection failed.", { cause: error });
}

const abortError = (reason: unknown): Error => (reason instanceof Error ? reason : new Error("The call was aborted.", { cause: reason }));

/**
 * One request on one connection (platform 0013). The client never ends its side after writing: the helper
 * treats that as the client leaving. Reads reply lines, and can hand over the raw bytes after a `file` line.
 */
export class HelperConnection {
  private readonly socket: Socket;
  private readonly chunks: AsyncIterator<Buffer>;
  private readonly replyTimeoutMs: number;
  private buffered = Buffer.alloc(0);

  private constructor(socket: Socket, replyTimeoutMs: number) {
    this.socket = socket;
    this.chunks = socket[Symbol.asyncIterator]();
    this.replyTimeoutMs = replyTimeoutMs;
  }

  static async open(socketPath: string, request: string, options: ConnectionOptions): Promise<HelperConnection> {
    const socket = await new Promise<Socket>((resolve, reject) => {
      const candidate = connect(socketPath);
      const abort = (): void => {
        candidate.destroy(abortError(options.signal?.reason));
      };
      const timer = setTimeout(
        () => candidate.destroy(new HelperUnavailable("Connecting to the helper timed out.")),
        options.connectTimeoutMs,
      );
      options.signal?.addEventListener("abort", abort, { once: true });
      candidate.once("error", (error) => {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", abort);
        reject(toUnavailable(error));
      });
      candidate.once("connect", () => {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", abort);
        candidate.removeAllListeners("error");
        resolve(candidate);
      });
      if (options.signal?.aborted === true) abort();
    });
    const connection = new HelperConnection(socket, options.replyTimeoutMs);
    if (options.signal !== undefined) {
      const signal = options.signal;
      const abort = (): void => {
        socket.destroy(abortError(signal.reason));
      };
      if (signal.aborted) abort();
      else {
        signal.addEventListener("abort", abort, { once: true });
        socket.once("close", () => signal.removeEventListener("abort", abort));
      }
    }
    // Errors surface through the iterator; this keeps a late one from being unhandled.
    socket.on("error", () => undefined);
    socket.write(`${request}\n`);
    return connection;
  }

  /** The next reply line, parsed; an `error` line throws `HelperError`. */
  async readReply(): Promise<ReplyLine> {
    const text = await this.readLineText();
    let parsed: ReplyLine;
    try {
      parsed = replyLineSchema.parse(JSON.parse(text));
    } catch (error) {
      this.close();
      throw new HelperError("Internal", "The helper sent a reply that is not valid.", { cause: error });
    }
    if (parsed.type === "error") {
      this.close();
      throw new HelperError(parsed.code, parsed.message, {
        ...(parsed.reason === undefined ? {} : { reason: parsed.reason }),
        ...(parsed.property === undefined ? {} : { property: parsed.property }),
      });
    }
    return parsed;
  }

  /** What follows the last line read, as a stream. Closing it closes the connection. */
  rawBody(): Readable {
    const leftover = this.buffered;
    this.buffered = Buffer.alloc(0);
    const chunks = this.chunks;
    const socket = this.socket;
    const body = Readable.from(
      (async function* () {
        if (leftover.length > 0) yield leftover;
        try {
          for (;;) {
            const next = await chunks.next();
            if (next.done === true) return;
            yield next.value;
          }
        } catch (error) {
          throw toUnavailable(error);
        }
      })(),
      { objectMode: false },
    );
    body.once("close", () => socket.destroy());
    return body;
  }

  close(): void {
    this.socket.destroy();
  }

  private async readLineText(): Promise<string> {
    for (;;) {
      const newline = this.buffered.indexOf(0x0a);
      if (newline >= 0) {
        const line = this.buffered.subarray(0, newline).toString("utf8");
        this.buffered = this.buffered.subarray(newline + 1);
        return line;
      }
      this.buffered = Buffer.concat([this.buffered, await this.nextChunk()]);
    }
  }

  private async nextChunk(): Promise<Buffer> {
    let timer: NodeJS.Timeout | undefined;
    const silence = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new HelperUnavailable("The helper did not answer in time.")), this.replyTimeoutMs);
    });
    try {
      const next = await Promise.race([this.chunks.next(), silence]);
      if (next.done === true) throw new HelperUnavailable("The helper closed the connection before it finished its reply.");
      return next.value;
    } catch (error) {
      this.close();
      throw toUnavailable(error);
    } finally {
      clearTimeout(timer);
    }
  }
}
