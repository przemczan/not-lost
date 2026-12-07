import type { Socket } from "node:net";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { helperOperations, type HelperOperationName } from "@notlost/contracts";
import { HelperFailure } from "../failure.ts";
import type { CallContext, EntriesReply, FileReply, HandlerMap, ManagedRun } from "../types.ts";
import { writeLine } from "./lines.ts";

export interface DispatchInput {
  readonly handlers: HandlerMap;
  readonly name: HelperOperationName;
  /** Already parsed with the operation's schema. */
  readonly args: unknown;
  readonly socket: Socket;
  readonly controller: AbortController;
  /** Null for no timeout. */
  readonly timeoutMs: number | null;
}

type AnyHandler = (args: unknown, call: CallContext) => Promise<unknown>;

const field = (value: unknown, key: string | symbol): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;

const isManagedRun = (value: unknown): value is ManagedRun =>
  typeof field(value, "handle") === "string" && typeof field(value, "events") === "function" && field(value, "result") instanceof Promise;

const isEntriesReply = (value: unknown): value is EntriesReply =>
  typeof field(field(value, "batches"), Symbol.asyncIterator) === "function" &&
  typeof field(value, "truncated") === "function" &&
  typeof field(value, "notInSnapshot") === "boolean";

const isFileReply = (value: unknown): value is FileReply =>
  typeof field(value, "header") === "object" && field(value, "body") instanceof Readable;

function internalReply<Reply>(reply: unknown, isReply: (value: unknown) => value is Reply): Reply {
  if (!isReply(reply)) throw new HelperFailure("Internal", "The helper produced a reply that does not match its operation.");
  return reply;
}

function handlerFor(handlers: HandlerMap, name: HelperOperationName): AnyHandler {
  const handler: unknown = handlers[name];
  if (typeof handler !== "function") throw new HelperFailure("Internal", "The helper has no handler for that operation.");
  return async (args, call) => await handler(args, call);
}

/** Runs the handler and writes the reply lines. Throws what the handler threw, for the caller to send as an `error` line. */
export async function dispatch(input: DispatchInput): Promise<void> {
  const { name, socket, controller } = input;
  const handler = handlerFor(input.handlers, name);
  const call: CallContext = { signal: controller.signal };
  const invoke = (): Promise<unknown> => handler(input.args, call);

  switch (helperOperations[name].kind) {
    case "unary": {
      const result = await withTimeout(invoke(), input.timeoutMs, controller);
      const checked = helperOperations[name].result.safeParse(result);
      if (!checked.success) throw new HelperFailure("Internal", "The helper produced a result that does not match its contract.");
      await writeLine(socket, { type: "result", result: checked.data });
      return;
    }
    case "run":
      await replyWithRun(internalReply(await invoke(), isManagedRun), name === "rsync.attach" ? attachedSequence(input.args) : 0, input);
      return;
    case "entries":
      await replyWithEntries(internalReply(await invoke(), isEntriesReply), input);
      return;
    case "file":
      await replyWithFile(internalReply(await invoke(), isFileReply), input);
      return;
  }
}

function attachedSequence(args: unknown): number {
  const afterSeq = field(args, "afterSeq");
  return typeof afterSeq === "number" ? afterSeq : 0;
}

function withTimeout<Value>(work: Promise<Value>, timeoutMs: number | null, controller: AbortController): Promise<Value> {
  if (timeoutMs === null) return work;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      controller.abort();
      reject(new HelperFailure("TimedOut", "The operation took too long."));
    }, timeoutMs);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

function ensureClientStillThere(controller: AbortController): void {
  if (controller.signal.aborted) throw new HelperFailure("Cancelled", "The connection closed.");
}

async function replyWithRun(run: ManagedRun, afterSeq: number, { socket, controller }: DispatchInput): Promise<void> {
  await writeLine(socket, { type: "run", handle: run.handle });
  for await (const { seq, event } of run.events(afterSeq, controller.signal)) {
    await writeLine(socket, { type: "event", seq, event });
  }
  // A dropped connection only stops the listening: the run goes on, and `rsync.attach` reads its result later.
  ensureClientStillThere(controller);
  await writeLine(socket, { type: "end", result: await run.result });
}

async function replyWithEntries(reply: EntriesReply, { socket, controller }: DispatchInput): Promise<void> {
  for await (const entries of reply.batches) {
    ensureClientStillThere(controller);
    await writeLine(socket, { type: "entries", entries });
  }
  ensureClientStillThere(controller);
  await writeLine(socket, { type: "end", truncated: reply.truncated(), notInSnapshot: reply.notInSnapshot });
}

async function replyWithFile(reply: FileReply, { socket }: DispatchInput): Promise<void> {
  try {
    await writeLine(socket, { type: "file", ...reply.header });
    // Respects backpressure, ends the socket when the body ends and destroys the body (closing its file) when the socket closes first.
    await pipeline(reply.body, socket);
  } catch (error) {
    reply.body.destroy();
    throw error;
  }
}
