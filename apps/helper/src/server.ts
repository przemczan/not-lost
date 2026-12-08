import { createServer, type Server, type Socket } from "node:net";
import {
  helperOperations,
  helperRequestSchema,
  isHelperOperation,
  MAX_OPEN_CONNECTIONS,
  MAX_REQUEST_LINE_BYTES,
  operationTimeoutMs,
  REQUEST_DEADLINE_MS,
  type HelperErrorCode,
  type HelperOperationName,
} from "@notlost/contracts";
import type { Database } from "@notlost/core";
import type { BlockUsageOptions } from "./blockUsage.ts";
import { createHelperContext, type HelperContext, type HostPorts } from "./context.ts";
import { HelperFailure, isRefusal, toHelperFailure } from "./failure.ts";
import { dispatch } from "./frame/dispatch.ts";
import type { MountpointRoots } from "./guards/properties.ts";
import { readRequestLine, writeLine } from "./frame/lines.ts";
import { listenSecurely, unlinkQuietly, type ListenOptions } from "./frame/socket.ts";
import { createHandlers } from "./operations/index.ts";
import type { HandlerMap, HelperLogger } from "./types.ts";

export type { ListenOptions } from "./frame/socket.ts";

export interface StartHelperOptions {
  readonly ports: HostPorts;
  readonly openDb: () => Database;
  readonly keyPath: string;
  /** Default true: the key file must belong to root. */
  readonly requireRootOwnedKey?: boolean;
  readonly listen: ListenOptions;
  readonly mountRoot: string;
  readonly protectedPools: readonly string[];
  /** Tests only: where a mountpoint may be set. Default `/<pool>`, `/mnt`, `/media` and `/srv`. */
  readonly mountpointRoots?: MountpointRoots;
  /** Tests only: the proc, sys and dev trees block usage is read from. Default `/proc`, `/sys` and `/dev`. */
  readonly blockUsage?: BlockUsageOptions;
  readonly logger: HelperLogger;
  readonly version?: string;
  readonly detectRootPool?: () => Promise<string | null>;
  /** How long a client has to send its request line. Default 5 s. */
  readonly requestDeadlineMs?: number;
  /** Default 64. */
  readonly maxOpenConnections?: number;
  /** Replaces the per-operation timeout table. Null means no timeout. */
  readonly operationTimeoutMs?: (name: HelperOperationName) => number | null;
  /** Tests only: handlers to use instead of the real ones. */
  readonly handlers?: HandlerMap;
}

export interface RunningHelper {
  /** The socket the helper created, null when systemd passed it. */
  readonly socketPath: string | null;
  /** What SIGTERM does: cancels the runs, stops listening, closes the connections and resolves when done. */
  close(): Promise<void>;
  readonly context: HelperContext;
}

const MAX_LOGGED_OPERATION_LENGTH = 100;

interface ConnectionSettings {
  readonly handlers: HandlerMap;
  readonly logger: HelperLogger;
  readonly requestDeadlineMs: number;
  readonly timeoutFor: (name: HelperOperationName) => number | null;
}

export async function startHelper(options: StartHelperOptions): Promise<RunningHelper> {
  const context = createHelperContext({
    version: options.version ?? "0.0.0",
    ports: options.ports,
    openDb: options.openDb,
    keyPath: options.keyPath,
    requireRootOwnedKey: options.requireRootOwnedKey ?? true,
    mountRoot: options.mountRoot,
    protectedPools: options.protectedPools,
    ...(options.detectRootPool === undefined ? {} : { detectRootPool: options.detectRootPool }),
    ...(options.mountpointRoots === undefined ? {} : { mountpointRoots: options.mountpointRoots }),
    ...(options.blockUsage === undefined ? {} : { blockUsage: options.blockUsage }),
    logger: options.logger,
  });
  const settings: ConnectionSettings = {
    handlers: options.handlers ?? createHandlers(context),
    logger: options.logger,
    requestDeadlineMs: options.requestDeadlineMs ?? REQUEST_DEADLINE_MS,
    timeoutFor: options.operationTimeoutMs ?? operationTimeoutMs,
  };
  const maxOpenConnections = options.maxOpenConnections ?? MAX_OPEN_CONNECTIONS;
  // Not half-open: a client that ends its side has left, and that is how an early close cancels a call.
  const server = createServer();
  const open = new Map<Socket, AbortController>();

  server.on("connection", (socket) => {
    if (open.size >= maxOpenConnections) {
      socket.destroy();
      return;
    }
    const controller = new AbortController();
    open.set(socket, controller);
    socket.once("close", () => open.delete(socket));
    void serveConnection(socket, controller, settings);
  });

  const socketPath = await listenSecurely(server, options.listen);
  let closing: Promise<void> | undefined;

  return {
    socketPath,
    context,
    close() {
      closing ??= shutDown(server, open, context, socketPath);
      return closing;
    },
  };
}

async function shutDown(
  server: Server,
  open: Map<Socket, AbortController>,
  context: HelperContext,
  socketPath: string | null,
): Promise<void> {
  context.runs.cancelAll();
  const stopped = new Promise<void>((resolve) => server.close(() => resolve()));
  for (const [socket, controller] of open) {
    controller.abort();
    socket.destroy();
  }
  await stopped;
  if (socketPath !== null) unlinkQuietly(socketPath);
}

function parseRequest(line: string): { name: HelperOperationName; args: unknown } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw new HelperFailure("InvalidArguments", "The request is not valid JSON.");
  }
  const request = helperRequestSchema.safeParse(parsed);
  if (!request.success) throw new HelperFailure("InvalidArguments", "The request does not have an operation and arguments.");
  const { operation } = request.data;
  if (!isHelperOperation(operation)) throw new HelperFailure("UnknownOperation", "That operation is not allowed.");
  const args = helperOperations[operation].arguments.safeParse(request.data.arguments);
  if (!args.success) throw new HelperFailure("InvalidArguments", "The arguments are not valid for that operation.");
  return { name: operation, args: args.data };
}

/** The operation name to log: the raw one only as text of a sane length, never the arguments. */
function loggedOperation(line: string | undefined): string | undefined {
  if (line === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(line);
    const operation = typeof parsed === "object" && parsed !== null && "operation" in parsed ? parsed.operation : undefined;
    return typeof operation === "string" ? operation.slice(0, MAX_LOGGED_OPERATION_LENGTH) : undefined;
  } catch {
    return undefined;
  }
}

/** Gives the client a bounded time to read the rest, then closes the connection. */
function finishConnection(socket: Socket, graceMs: number): void {
  if (socket.destroyed) return;
  socket.end();
  const timer = setTimeout(() => socket.destroy(), graceMs);
  timer.unref();
  socket.once("close", () => clearTimeout(timer));
}

async function serveConnection(socket: Socket, controller: AbortController, settings: ConnectionSettings): Promise<void> {
  const started = performance.now();
  let finished = false;
  let line: string | undefined;
  let code: HelperErrorCode | undefined;
  let errorName: string | undefined;
  let mutating = true;
  socket.on("error", () => undefined);
  // A client that goes away early cancels what it asked for, but never a run: those belong to the helper.
  socket.once("close", () => {
    if (!finished) controller.abort();
  });

  try {
    line = await readRequestLine(socket, { maxBytes: MAX_REQUEST_LINE_BYTES, deadlineMs: settings.requestDeadlineMs });
    const { name, args } = parseRequest(line);
    mutating = helperOperations[name].mutating;
    await dispatch({ handlers: settings.handlers, name, args, socket, controller, timeoutMs: settings.timeoutFor(name) });
  } catch (error) {
    const failure = toHelperFailure(error);
    code = failure.code;
    if (failure.code === "Internal" && !(error instanceof HelperFailure)) errorName = error instanceof Error ? error.name : typeof error;
    await writeLine(socket, {
      type: "error",
      code: failure.code,
      message: failure.message,
      ...(failure.reason === undefined ? {} : { reason: failure.reason }),
      ...(failure.property === undefined ? {} : { property: failure.property }),
    });
  } finally {
    finished = true;
    logRequest(settings.logger, {
      operation: loggedOperation(line),
      mutating,
      code,
      errorName,
      durationMs: Math.round(performance.now() - started),
    });
    finishConnection(socket, settings.requestDeadlineMs);
  }
}

interface RequestLogFields {
  readonly operation: string | undefined;
  /** The contracts' flag for the operation; true when the request did not parse. */
  readonly mutating: boolean;
  readonly code: HelperErrorCode | undefined;
  readonly errorName: string | undefined;
  readonly durationMs: number;
}

/**
 * One line per request. Never the arguments or the raw line: they may hold a password.
 * A successful read-only request is at debug: the server's presence loop makes them every few seconds.
 */
function logRequest(logger: HelperLogger, fields: RequestLogFields): void {
  const outcome = fields.code === undefined ? "ok" : isRefusal(fields.code) ? "refused" : "failed";
  const entry = {
    operation: fields.operation,
    outcome,
    code: fields.code,
    durationMs: fields.durationMs,
    ...(fields.errorName === undefined ? {} : { errorName: fields.errorName }),
  };
  if (outcome === "ok" && !fields.mutating) logger.debug(entry, "helper request");
  else if (outcome === "ok") logger.info(entry, "helper request");
  else if (outcome === "refused") logger.warn(entry, "helper request refused");
  else logger.error(entry, "helper request failed");
}
