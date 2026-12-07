import { Readable } from "node:stream";
import {
  helperOperations,
  type FileEntry,
  type FileHeader,
  type HelperArguments,
  type HelperOperationName,
  type HelperOperationsOfKind,
  type HelperResult,
  operationTimeoutMs,
  type RsyncEventBody,
  type RsyncRunResult,
} from "@notlost/contracts";
import { AsyncQueue } from "./asyncQueue.ts";
import { HelperConnection, type ConnectionOptions } from "./connection.ts";
import { HelperError, HelperUnavailable } from "./errors.ts";

export interface HelperClientOptions {
  readonly socketPath: string;
  /** Default 2 s. A refused or timed-out connection is `HelperUnavailable`. */
  readonly connectTimeoutMs?: number;
  /**
   * How long the helper may stay silent before a reply line. By default a unary call waits the helper's own
   * timeout for the operation and a margin, so the helper's `TimedOut` arrives first; a stream waits 60 s.
   */
  readonly callTimeoutMs?: number;
}

export interface CallOptions {
  readonly signal?: AbortSignal;
}

export interface RsyncRunEvent {
  readonly seq: number;
  readonly event: RsyncEventBody;
}

/**
 * A run on the helper. The events are buffered here, so `result` settles without anyone reading them.
 * `detach()` drops the connection and leaves the run alone; cancel it with `call("rsync.cancel", ...)`.
 */
export interface RsyncRunHandle {
  readonly handle: string;
  readonly events: AsyncIterable<RsyncRunEvent>;
  readonly result: Promise<RsyncRunResult>;
  detach(): void;
}

export interface FileListing extends AsyncIterable<FileEntry[]> {
  /** True when the directory had more entries than the helper sends. Valid after the iteration ended. */
  readonly truncated: boolean;
  /** True when the view is a snapshot the path's dataset doesn't have. Valid after the iteration ended. */
  readonly notInSnapshot: boolean;
}

export interface FileRead extends FileHeader {
  /** Ends with an error if fewer bytes arrive than `range.length`. Destroy it to close the file on the helper. */
  readonly stream: Readable;
}

export interface HelperClient {
  call<Name extends HelperOperationsOfKind<"unary">>(
    operation: Name,
    args: HelperArguments<Name>,
    options?: CallOptions,
  ): Promise<HelperResult<Name>>;
  startRsync(args: HelperArguments<"rsync.start">, options?: CallOptions): Promise<RsyncRunHandle>;
  attachRsync(args: HelperArguments<"rsync.attach">, options?: CallOptions): Promise<RsyncRunHandle>;
  listFiles(args: HelperArguments<"files.list">, options?: CallOptions): FileListing;
  readFile(args: HelperArguments<"files.read">, options?: CallOptions): Promise<FileRead>;
}

const isResultOf = <Name extends HelperOperationName>(operation: Name, value: unknown): value is HelperResult<Name> =>
  helperOperations[operation].result.safeParse(value).success;

const DEFAULT_CONNECT_TIMEOUT_MS = 2000;
const DEFAULT_STREAM_SILENCE_MS = 60_000;
const HELPER_TIMEOUT_MARGIN_MS = 5000;

function defaultReplyTimeoutMs(operation: HelperOperationName): number {
  const helperTimeoutMs = operationTimeoutMs(operation);
  return helperTimeoutMs === null ? DEFAULT_STREAM_SILENCE_MS : helperTimeoutMs + HELPER_TIMEOUT_MARGIN_MS;
}

export function createHelperClient(options: HelperClientOptions): HelperClient {
  const connectionOptions = (operation: HelperOperationName, callOptions: CallOptions | undefined): ConnectionOptions => ({
    connectTimeoutMs: options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
    replyTimeoutMs: options.callTimeoutMs ?? defaultReplyTimeoutMs(operation),
    signal: callOptions?.signal,
  });

  const open = <Name extends HelperOperationName>(operation: Name, args: HelperArguments<Name>, callOptions?: CallOptions) => {
    const parsed = helperOperations[operation].arguments.safeParse(args);
    if (!parsed.success)
      return Promise.reject(new HelperError("InvalidArguments", "The arguments are not valid.", { cause: parsed.error }));
    return HelperConnection.open(
      options.socketPath,
      JSON.stringify({ operation, arguments: parsed.data }),
      connectionOptions(operation, callOptions),
    );
  };

  async function openRun<Name extends "rsync.start" | "rsync.attach">(
    operation: Name,
    args: HelperArguments<Name>,
    callOptions?: CallOptions,
  ): Promise<RsyncRunHandle> {
    const connection = await open(operation, args, callOptions);
    const first = await connection.readReply();
    if (first.type !== "run") {
      connection.close();
      throw protocolError(`Expected a run line, got ${first.type}.`);
    }
    return pumpRun(connection, first.handle);
  }

  return {
    async call(operation, args, callOptions) {
      const connection = await open(operation, args, callOptions);
      try {
        const reply = await connection.readReply();
        if (reply.type !== "result") throw protocolError(`Expected a result line, got ${reply.type}.`);
        const result = helperOperations[operation].result.parse(reply.result);
        if (!isResultOf(operation, result)) throw protocolError("The reply does not match the operation.");
        return result;
      } finally {
        connection.close();
      }
    },
    startRsync: (args, callOptions) => openRun("rsync.start", args, callOptions),
    attachRsync: (args, callOptions) => openRun("rsync.attach", args, callOptions),
    listFiles(args, callOptions) {
      let truncated = false;
      let notInSnapshot = false;
      const batches = async function* (): AsyncGenerator<FileEntry[], void> {
        const connection = await open("files.list", args, callOptions);
        try {
          for (;;) {
            const line = await connection.readReply();
            if (line.type === "entries") yield line.entries;
            else if (line.type === "end" && "truncated" in line) {
              truncated = line.truncated;
              notInSnapshot = line.notInSnapshot;
              return;
            } else throw protocolError(`Unexpected ${line.type} line in a listing.`);
          }
        } finally {
          connection.close();
        }
      };
      return {
        [Symbol.asyncIterator]: batches,
        get truncated() {
          return truncated;
        },
        get notInSnapshot() {
          return notInSnapshot;
        },
      };
    },
    async readFile(args, callOptions) {
      const connection = await open("files.read", args, callOptions);
      const header = await connection.readReply();
      if (header.type !== "file") {
        connection.close();
        throw protocolError(`Expected a file line, got ${header.type}.`);
      }
      const { size, range } = header;
      return { size, range, stream: checkedBody(connection.rawBody(), range.length) };
    },
  };
}

function protocolError(message: string): HelperError {
  return new HelperError("Internal", `The helper broke the protocol: ${message}`);
}

function pumpRun(connection: HelperConnection, handle: string): RsyncRunHandle {
  const events = new AsyncQueue<RsyncRunEvent>();
  let settle: { resolve(result: RsyncRunResult): void; reject(error: unknown): void } | undefined;
  const result = new Promise<RsyncRunResult>((resolve, reject) => {
    settle = { resolve, reject };
  });
  // The result may never be awaited, such as when the caller only watches the events.
  result.catch(() => undefined);

  void (async () => {
    try {
      for (;;) {
        const line = await connection.readReply();
        if (line.type === "event") events.push({ seq: line.seq, event: line.event });
        else if (line.type === "end" && "result" in line) {
          events.close();
          settle?.resolve(line.result);
          return;
        } else throw protocolError(`Unexpected ${line.type} line in a run.`);
      }
    } catch (error) {
      events.fail(error);
      settle?.reject(error);
    } finally {
      connection.close();
    }
  })();

  return { handle, events, result, detach: () => connection.close() };
}

function checkedBody(body: Readable, expectedBytes: number): Readable {
  const checked = Readable.from(
    (async function* () {
      let received = 0;
      for await (const chunk of body as AsyncIterable<Buffer>) {
        received += chunk.length;
        yield chunk;
      }
      if (received < expectedBytes) throw new HelperUnavailable(`The file ended after ${received} of ${expectedBytes} bytes.`);
    })(),
    { objectMode: false },
  );
  // A stream destroyed before it was read never starts its generator, so close the source ourselves.
  checked.once("close", () => body.destroy());
  return checked;
}
