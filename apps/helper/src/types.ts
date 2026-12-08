import type { Readable } from "node:stream";
import type {
  FileEntry,
  FileHeader,
  HelperOperationName,
  HelperOperations,
  RsyncEventBody,
  RsyncRunResult,
  RsyncRunSummary,
} from "@notlost/contracts";
import type { z } from "zod";

/** The part of a pino logger the helper uses, so tests can capture what is logged. */
export interface HelperLogger {
  debug(fields: object, message?: string): void;
  info(fields: object, message?: string): void;
  warn(fields: object, message?: string): void;
  error(fields: object, message?: string): void;
}

/** What a handler knows about its connection. */
export interface CallContext {
  /** Aborted when the client closes the connection or the helper shuts down. */
  readonly signal: AbortSignal;
}

export interface RunEvent {
  readonly seq: number;
  readonly event: RsyncEventBody;
}

/** An rsync run the helper owns. It outlives the connection that started it. */
export interface ManagedRun {
  readonly handle: string;
  /** The buffered events with `seq` above `afterSeq`, then live ones, ending when the run ends. Stops early on `signal`. */
  events(afterSeq: number, signal: AbortSignal): AsyncIterable<RunEvent>;
  readonly result: Promise<RsyncRunResult>;
}

/** The registry of runs: ring buffers, retention and cancel. Implemented in `runs/registry.ts`. */
export interface RunRegistryView {
  get(handle: string): ManagedRun | undefined;
  list(): RsyncRunSummary[];
  /** Cancels a running run; false when the handle is unknown or the run is over. */
  cancel(handle: string): boolean;
  activeCount(): number;
  cancelAll(): void;
}

export interface EntriesReply {
  /** Batches of at most 500 entries, never more than 50,000 entries in all. */
  readonly batches: AsyncIterable<FileEntry[]>;
  /** Valid once `batches` has ended. */
  truncated(): boolean;
  /** The view is a snapshot the path's dataset doesn't have: `batches` is empty. */
  readonly notInSnapshot: boolean;
}

export interface FileReply {
  readonly header: FileHeader;
  /** Exactly `header.range.length` bytes. Destroying it closes the file and ends the pool's use. */
  readonly body: Readable;
}

type Parsed<Name extends HelperOperationName> = z.output<HelperOperations[Name]["arguments"]>;
type Result<Name extends HelperOperationName> = z.output<HelperOperations[Name]["result"]>;

export type UnaryHandler<Name extends HelperOperationName> = (args: Parsed<Name>, call: CallContext) => Promise<Result<Name>>;
export type RunHandler<Name extends HelperOperationName> = (args: Parsed<Name>, call: CallContext) => Promise<ManagedRun>;
export type EntriesHandler<Name extends HelperOperationName> = (args: Parsed<Name>, call: CallContext) => Promise<EntriesReply>;
export type FileHandler<Name extends HelperOperationName> = (args: Parsed<Name>, call: CallContext) => Promise<FileReply>;

/** A handler gets arguments the schema has parsed already and checks them against host state. */
export type HandlerFor<Name extends HelperOperationName> = HelperOperations[Name]["kind"] extends "unary"
  ? UnaryHandler<Name>
  : HelperOperations[Name]["kind"] extends "run"
    ? RunHandler<Name>
    : HelperOperations[Name]["kind"] extends "entries"
      ? EntriesHandler<Name>
      : FileHandler<Name>;

export type Handlers<Names extends HelperOperationName> = { readonly [Name in Names]: HandlerFor<Name> };

export type HandlerMap = Handlers<HelperOperationName>;
