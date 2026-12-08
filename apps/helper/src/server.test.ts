import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { helperOperations, isHelperOperation, MAX_REQUEST_LINE_BYTES, type HelperOperationName } from "@notlost/contracts";
import { openDatabase } from "@notlost/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HelperFailure } from "./failure.ts";
import { parseReplyLines, rawRequest, request } from "./frame/testClient.ts";
import { startHelper, type RunningHelper, type StartHelperOptions } from "./server.ts";
import { createTestHost, type TestHost } from "./testing/context.ts";
import type { HandlerMap, ManagedRun } from "./types.ts";

const directories: string[] = [];
const helpers: RunningHelper[] = [];

afterEach(async () => {
  for (const helper of helpers.splice(0)) await helper.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

interface Started {
  readonly helper: RunningHelper;
  readonly host: TestHost;
  readonly socketPath: string;
  readonly directory: string;
}

async function start(
  overrides: Partial<StartHelperOptions> = {},
  handlers?: Partial<Record<HelperOperationName, unknown>>,
): Promise<Started> {
  const directory = mkdtempSync(join(tmpdir(), "h-"));
  directories.push(directory);
  const host = createTestHost({ tmpDir: directory });
  const socketPath = join(directory, "s");
  const helper = await startHelper({
    ports: host.fakes,
    openDb: () => openDatabase(host.databasePath, { readonly: true }),
    keyPath: host.keyPath,
    requireRootOwnedKey: false,
    listen: { kind: "path", socketPath },
    mountRoot: host.mountRoot,
    protectedPools: [],
    logger: host.logger,
    version: "1.2.3",
    detectRootPool: async () => null,
    ...(handlers === undefined ? {} : { handlers: stubHandlers(handlers) }),
    ...overrides,
  });
  helpers.push(helper);
  return { helper, host, socketPath, directory };
}

function stubHandlers(overrides: Partial<Record<HelperOperationName, unknown>>): HandlerMap {
  const handlers: Record<string, unknown> = {};
  for (const name of Object.keys(helperOperations).filter(isHelperOperation)) {
    handlers[name] =
      overrides[name] ??
      (() => {
        throw new HelperFailure("Internal", "stub");
      });
  }
  if (!isHandlerMap(handlers)) throw new Error("Not every operation has a handler.");
  return handlers;
}

const isHandlerMap = (value: Record<string, unknown>): value is HandlerMap =>
  Object.keys(helperOperations).every((name) => typeof value[name] === "function");

const errorLine = (code: string) => expect.objectContaining({ type: "error", code });

describe("requests", () => {
  it("answers helper.status through the real handler", async () => {
    const { socketPath } = await start();
    expect(await request(socketPath, "helper.status")).toEqual([
      { type: "result", result: { version: "1.2.3", protocol: 2, keyPresent: true, runs: 0 } },
    ]);
  });

  it("refuses a line over the limit", async () => {
    const { socketPath } = await start();
    const reply = await rawRequest(socketPath, "a".repeat(MAX_REQUEST_LINE_BYTES + 1));
    expect(parseReplyLines(reply)).toEqual([errorLine("InvalidArguments")]);
  });

  it("accepts a line of exactly the limit and answers InvalidArguments for its content", async () => {
    const { socketPath } = await start();
    const reply = await rawRequest(socketPath, `${"a".repeat(MAX_REQUEST_LINE_BYTES)}\n`);
    expect(parseReplyLines(reply)).toEqual([errorLine("InvalidArguments")]);
  });

  it("answers TimedOut when the request does not arrive in time", async () => {
    const { socketPath } = await start({ requestDeadlineMs: 80 });
    const reply = await rawRequest(socketPath, '{"operation":');
    expect(parseReplyLines(reply)).toEqual([errorLine("TimedOut")]);
  });

  it("refuses bad JSON and a wrong shape", async () => {
    const { socketPath } = await start();
    for (const payload of ["not json\n", '{"operation":"helper.status"}\n', "[]\n"]) {
      expect(parseReplyLines(await rawRequest(socketPath, payload)), payload).toEqual([errorLine("InvalidArguments")]);
    }
  });

  it("refuses and logs an unknown operation", async () => {
    const { socketPath, host } = await start();
    expect(await request(socketPath, "rm.all", { path: "/" })).toEqual([errorLine("UnknownOperation")]);
    await vi.waitFor(() => expect(host.logger.lines).toHaveLength(1));
    expect(host.logger.lines[0]?.fields).toMatchObject({ operation: "rm.all", outcome: "refused", code: "UnknownOperation" });
    expect(host.logger.lines[0]?.fields["durationMs"]).toEqual(expect.any(Number));
    expect(JSON.stringify(host.logger.lines)).not.toContain("path");
  });

  it("refuses the protocol 1 names of the renamed pool and dataset operations", async () => {
    const { socketPath } = await start();
    const renamed = [
      ["zpool.listImportable", {}],
      ["zpool.listImported", {}],
      ["zpool.import", { guid: "111" }],
      ["zpool.importForce", { guid: "111" }],
      ["zpool.export", { pool: "tank" }],
      ["zfs.listDatasets", { pool: "tank" }],
      ["zfs.mount", { dataset: "tank/data" }],
      ["zfs.unmount", { dataset: "tank/data" }],
    ] as const;
    for (const [name, args] of renamed) expect(await request(socketPath, name, args), name).toEqual([errorLine("UnknownOperation")]);
  });

  it("does not treat object prototype names as operations", async () => {
    const { socketPath } = await start();
    for (const name of ["__proto__", "toString", "constructor", "hasOwnProperty"]) {
      expect(await request(socketPath, name), name).toEqual([errorLine("UnknownOperation")]);
    }
  });

  it("refuses invalid arguments", async () => {
    const { socketPath } = await start();
    expect(await request(socketPath, "usb.bind", { busId: "2-1; rm" })).toEqual([errorLine("InvalidArguments")]);
    expect(await request(socketPath, "helper.status", { extra: 1 })).toEqual([errorLine("InvalidArguments")]);
  });

  it("serves 200 status calls and drops connections beyond the cap", async () => {
    const { socketPath } = await start();
    for (let wave = 0; wave < 4; wave += 1) {
      const replies = await Promise.all(Array.from({ length: 50 }, () => request(socketPath, "helper.status")));
      for (const reply of replies) expect(reply[0]).toMatchObject({ type: "result" });
    }

    const silent = Array.from({ length: 70 }, () => connect(socketPath));
    let closed = 0;
    for (const socket of silent) {
      socket.on("error", () => undefined);
      socket.on("close", () => (closed += 1));
    }
    await vi.waitFor(() => expect(closed).toBe(6));
    for (const socket of silent) socket.destroy();
  });
});

describe("socket", () => {
  it("refuses to serve a socket the group or others can reach, and removes it", async () => {
    const directory = mkdtempSync(join(tmpdir(), "h-"));
    directories.push(directory);
    const host = createTestHost({ tmpDir: directory });
    const socketPath = join(directory, "s");
    await expect(
      startHelper({
        ports: host.fakes,
        openDb: () => openDatabase(host.databasePath, { readonly: true }),
        keyPath: host.keyPath,
        requireRootOwnedKey: false,
        listen: { kind: "path", socketPath, socketModeForTests: 0o660 },
        mountRoot: host.mountRoot,
        protectedPools: [],
        logger: host.logger,
      }),
    ).rejects.toThrow(/refuses to serve/);
    expect(existsSync(socketPath)).toBe(false);
  });

  it("creates the socket with mode 0600", async () => {
    const { socketPath } = await start();
    const { statSync } = await import("node:fs");
    expect(statSync(socketPath).mode & 0o777).toBe(0o600);
  });

  it("will not replace a file that is not a socket", async () => {
    const directory = mkdtempSync(join(tmpdir(), "h-"));
    directories.push(directory);
    const host = createTestHost({ tmpDir: directory });
    const socketPath = join(directory, "s");
    writeFileSync(socketPath, "precious");
    await expect(
      startHelper({
        ports: host.fakes,
        openDb: () => openDatabase(host.databasePath, { readonly: true }),
        keyPath: host.keyPath,
        listen: { kind: "path", socketPath },
        mountRoot: host.mountRoot,
        protectedPools: [],
        logger: host.logger,
      }),
    ).rejects.toThrow(/not a socket/);
    expect(existsSync(socketPath)).toBe(true);
  });
});

describe("unary operations", () => {
  it("answers Internal and logs when a result does not match its contract", async () => {
    const { socketPath, host } = await start({}, { "helper.status": async () => ({ version: 1 }) });
    expect(await request(socketPath, "helper.status")).toEqual([errorLine("Internal")]);
    await vi.waitFor(() => expect(host.logger.lines).toHaveLength(1));
    expect(host.logger.lines[0]).toMatchObject({
      level: "error",
      fields: { operation: "helper.status", outcome: "failed", code: "Internal" },
    });
  });

  it("answers TimedOut and aborts the call when the handler is too slow", async () => {
    let signal: AbortSignal | undefined;
    const { socketPath } = await start(
      { operationTimeoutMs: () => 50 },
      {
        "helper.status": (_args: unknown, call: { signal: AbortSignal }) => {
          signal = call.signal;
          return new Promise(() => undefined);
        },
      },
    );
    expect(await request(socketPath, "helper.status")).toEqual([errorLine("TimedOut")]);
    expect(signal?.aborted).toBe(true);
  });

  it("maps what a handler throws", async () => {
    const { socketPath } = await start({}, { "usb.list": async () => Promise.reject(new TypeError("secret detail")) });
    const reply = await request(socketPath, "usb.list");
    expect(reply).toEqual([{ type: "error", code: "Internal", message: "The helper failed unexpectedly." }]);
  });

  it("aborts the call when the client goes away", async () => {
    let signal: AbortSignal | undefined;
    const started = Promise.withResolvers<void>();
    const { socketPath } = await start(
      {},
      {
        "usb.list": (_args: unknown, call: { signal: AbortSignal }) => {
          signal = call.signal;
          started.resolve();
          return new Promise(() => undefined);
        },
      },
    );
    const socket = connect(socketPath);
    socket.on("error", () => undefined);
    socket.write('{"operation":"usb.list","arguments":{}}\n');
    await started.promise;
    socket.destroy();
    await vi.waitFor(() => expect(signal?.aborted).toBe(true));
  });
});

describe("logging", () => {
  it("logs a successful read-only request at debug and a successful change at info", async () => {
    const { socketPath, host } = await start(
      {},
      {
        "usb.list": async () => ({ devices: [] }),
        "smb.mount": async () => ({ mountPoint: "/m" }),
      },
    );
    await request(socketPath, "usb.list");
    await request(socketPath, "smb.mount", { shareId: randomUUID(), mountId: randomUUID() });
    await vi.waitFor(() => expect(host.logger.lines).toHaveLength(2));
    expect(host.logger.lines).toMatchObject([
      { level: "debug", message: "helper request", fields: { operation: "usb.list", outcome: "ok" } },
      { level: "info", message: "helper request", fields: { operation: "smb.mount", outcome: "ok" } },
    ]);
  });

  it("logs a refused or failed read-only request at warn and error", async () => {
    const { socketPath, host } = await start(
      {},
      {
        "usb.list": async () => Promise.reject(new TypeError("broken")),
        "pool.listImported": async () => Promise.reject(new HelperFailure("NotFound", "No such pool.")),
      },
    );
    await request(socketPath, "usb.list");
    await request(socketPath, "pool.listImported");
    await vi.waitFor(() => expect(host.logger.lines).toHaveLength(2));
    expect(host.logger.lines).toMatchObject([
      { level: "error", fields: { operation: "usb.list", outcome: "failed", code: "Internal", errorName: "TypeError" } },
      { level: "warn", fields: { operation: "pool.listImported", outcome: "refused", code: "NotFound" } },
    ]);
  });

  it("never logs the arguments of secrets.encrypt or smb.mount", async () => {
    const { socketPath, host } = await start(
      {},
      {
        "secrets.encrypt": async () => ({ ciphertext: "c" }),
        "smb.mount": async () => ({ mountPoint: "/m" }),
      },
    );
    await request(socketPath, "secrets.encrypt", {
      shareId: randomUUID(),
      address: "nas.example.lan",
      username: "alice-user",
      plaintext: "hunter2-password",
    });
    await request(socketPath, "smb.mount", { shareId: randomUUID(), mountId: "11111111-1111-4111-8111-111111111111" });
    await vi.waitFor(() => expect(host.logger.lines).toHaveLength(2));
    const logged = JSON.stringify(host.logger.lines);
    for (const secret of ["hunter2", "nas.example", "alice-user", "11111111-1111", "plaintext", "shareId"])
      expect(logged).not.toContain(secret);
    expect(host.logger.lines.map((line) => line.fields["operation"])).toEqual(["secrets.encrypt", "smb.mount"]);
    expect(host.logger.lines.every((line) => line.fields["outcome"] === "ok")).toBe(true);
  });

  it("never logs the typed text of a confirmation, whatever the request is refused for", async () => {
    const { socketPath, host } = await start();
    const confirmation = { id: randomUUID(), typed: "WD Elements typed-secret" };
    expect(await request(socketPath, "disk.wipe", { busId: "2-4", confirmation })).toEqual([errorLine("NotFound")]);
    expect(await request(socketPath, "pool.destroy", { pool: "tank", confirmation })).toEqual([errorLine("NotFound")]);
    const device = { busId: "3-1", partition: "whole" };
    expect(await request(socketPath, "pool.replaceMirrorDisk", { pool: "tank", member: "11", device, confirmation })).toEqual([
      errorLine("NotFound"),
    ]);
    expect(await request(socketPath, "pool.export", { pool: "tank", confirmation })).toEqual([errorLine("InvalidArguments")]);
    const requestLines = () => host.logger.lines.filter((line) => line.message?.startsWith("helper request") === true);
    await vi.waitFor(() => expect(requestLines()).toHaveLength(4));
    const logged = JSON.stringify(host.logger.lines);
    for (const argument of ["typed-secret", "typed"]) expect(logged).not.toContain(argument);
    expect(requestLines().map((line) => line.fields["outcome"])).toEqual(["refused", "refused", "refused", "refused"]);
    // The confirmed operations journal their confirmation id too, refused or not.
    const journalled = host.logger.lines.filter((line) => line.message?.startsWith("confirmed operation") === true);
    expect(journalled.map((line) => [line.fields["operation"], line.fields["confirmationId"]])).toEqual([
      ["disk.wipe", confirmation.id],
      ["pool.destroy", confirmation.id],
      ["pool.replaceMirrorDisk", confirmation.id],
    ]);
  });
});

function fakeRun(events: number, afterSeqSeen: (afterSeq: number) => void): ManagedRun {
  return {
    handle: randomUUID(),
    async *events(afterSeq) {
      afterSeqSeen(afterSeq);
      for (let seq = afterSeq + 1; seq <= events; seq += 1)
        yield { seq, event: { type: "progress", bytes: seq, percent: seq, bytesPerSecond: 1 } };
    },
    result: Promise.resolve({ exitCode: 0, cancelled: false, stats: null, failure: null }),
  };
}

describe("streams", () => {
  it("streams a run's events and result, attaching after a sequence", async () => {
    const seen: number[] = [];
    const { socketPath } = await start({}, { "rsync.attach": async () => fakeRun(3, (afterSeq) => seen.push(afterSeq)) });
    const handle = randomUUID();
    const reply = await request(socketPath, "rsync.attach", { handle, afterSeq: 1 });
    expect(reply.map((line) => line["type"])).toEqual(["run", "event", "event", "end"]);
    expect(reply.filter((line) => line["type"] === "event").map((line) => line["seq"])).toEqual([2, 3]);
    expect(seen).toEqual([1]);
    expect(await request(socketPath, "rsync.attach", { handle })).toHaveLength(5);
    expect(seen).toEqual([1, 0]);
  });

  it("starts a run from sequence 0", async () => {
    const seen: number[] = [];
    const { socketPath } = await start({}, { "rsync.start": async () => fakeRun(1, (afterSeq) => seen.push(afterSeq)) });
    await request(socketPath, "rsync.start", {
      mountId: randomUUID(),
      sourceSubpath: "",
      pool: "tank",
      destinationPath: "",
      mirror: false,
      excludes: [],
      dryRun: true,
    });
    expect(seen).toEqual([0]);
  });

  it("answers an error line when the run is gone", async () => {
    const { socketPath } = await start(
      {},
      {
        "rsync.attach": async () => {
          throw new HelperFailure("NotFound", "No such run.");
        },
      },
    );
    expect(await request(socketPath, "rsync.attach", { handle: randomUUID() })).toEqual([errorLine("NotFound")]);
  });

  it("streams entries in batches then the end line", async () => {
    const entry = { name: "a", nameIsUtf8: true, nameBase64: null, kind: "file", size: 1, modifiedAt: null, linkTarget: null, error: null };
    const { socketPath } = await start(
      {},
      {
        "files.list": async () => ({
          batches: (async function* () {
            yield [entry];
            yield [entry, entry];
          })(),
          truncated: () => true,
          notInSnapshot: false,
        }),
      },
    );
    const reply = await request(socketPath, "files.list", { dataset: "tank", view: "live", path: "" });
    expect(reply.map((line) => line["type"])).toEqual(["entries", "entries", "end"]);
    expect(reply[2]).toEqual({ type: "end", truncated: true, notInSnapshot: false });
  });

  it("sends a file header then the raw bytes, and ends the connection", async () => {
    const body = Buffer.concat([Buffer.from([0, 1, 2, 10, 255]), Buffer.alloc(1_000_000, 7)]);
    const { socketPath } = await start(
      {},
      {
        "files.read": async () => ({
          header: { size: body.length, range: { start: 0, length: body.length } },
          body: Readable.from([body]),
        }),
      },
    );
    const reply = await rawRequest(
      socketPath,
      `${JSON.stringify({ operation: "files.read", arguments: { dataset: "tank", view: "live", path: "f" } })}\n`,
    );
    const newline = reply.indexOf(10);
    expect(JSON.parse(reply.subarray(0, newline).toString())).toEqual({
      type: "file",
      size: body.length,
      range: { start: 0, length: body.length },
    });
    expect(reply.subarray(newline + 1).equals(body)).toBe(true);
  });

  it("destroys the file body when the client closes first", async () => {
    const body = new Readable({ read() {} });
    body.push(Buffer.alloc(1024));
    const { socketPath } = await start({}, { "files.read": async () => ({ header: { size: 10, range: { start: 0, length: 10 } }, body }) });
    const socket = connect(socketPath);
    socket.on("error", () => undefined);
    socket.write(`${JSON.stringify({ operation: "files.read", arguments: { dataset: "tank", view: "live", path: "f" } })}\n`);
    await new Promise((resolve) => socket.once("data", resolve));
    socket.destroy();
    await vi.waitFor(() => expect(body.destroyed).toBe(true));
  });
});

describe("close", () => {
  it("cancels the runs, drops open connections and removes the socket", async () => {
    const { helper, socketPath } = await start();
    const cancelAll = vi.spyOn(helper.context.runs, "cancelAll");
    const silent = connect(socketPath);
    const closed = new Promise((resolve) => silent.once("close", resolve));
    silent.on("error", () => undefined);
    await new Promise((resolve) => silent.once("connect", resolve));
    await helper.close();
    await closed;
    expect(cancelAll).toHaveBeenCalledTimes(1);
    expect(existsSync(socketPath)).toBe(false);
    await helper.close();
    expect(cancelAll).toHaveBeenCalledTimes(1);
  });
});
