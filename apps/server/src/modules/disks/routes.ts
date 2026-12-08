import {
  getPoolAdditionRoute,
  getPoolSpaceRoute,
  poolAdditionParamsSchema,
  startPoolAdditionRoute,
  type PoolAdditionErrorCode,
  addPreparedDiskRoute,
  attachMirrorDiskRoute,
  getMirrorDiskRoute,
  leaveMirrorDiskRoute,
  markMirrorDiskLostRoute,
  poolMemberParamsSchema,
  replaceMirrorDiskRoute,
  startMirrorDiskRoute,
  type MirrorDiskErrorCode,
  additionIdParamsSchema,
  backToPartitionsRoute,
  createPoolsRoute,
  destroyPoolRoute,
  destroyPreparedPoolRoute,
  getPreparationRoute,
  listPreparationCandidatesRoute,
  preparationParamsSchema,
  wipeDiskRoute,
  writePartitionsRoute,
  confirmAdditionRoute,
  confirmPortRoute,
  DISK_EVENTS_HEARTBEAT_MS,
  diskDetailSchema,
  diskIdParamsSchema,
  diskAdditionSchema,
  diskEventsRoute,
  errorBodySchema,
  diskListSchema,
  exportPoolRoute,
  getAdditionRoute,
  getDiskLayoutRoute,
  getDiskRoute,
  getPoolRoute,
  getPoolStatusRoute,
  importAnywayRoute,
  listDisksRoute,
  listUsbDisksRoute,
  openReadOnlyRoute,
  poolIdParamsSchema,
  scrubPoolRoute,
  sleepDiskRoute,
  sleepPoolRoute,
  startAdditionRoute,
  updateDiskRoute,
  wakeDiskRoute,
  wakePoolRoute,
  type DiskEvent,
  type ErrorBody,
  removeDiskRoute,
  type DiskRemoveErrorCode,
  type PoolDestroyErrorCode,
  type SleepDiskBody,
} from "@notlost/contracts";
import type { FastifyInstance, FastifyError, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { answerRequestError } from "../../request-error.ts";
import {
  DiskError,
  DiskRemoveError,
  MirrorDiskError,
  MirrorDiskLostError,
  PoolAdditionError,
  PoolDestroyError,
  PreparationError,
  type DiskDevices,
  type DiskErrorCode,
  type ManualSleepOptions,
  type PreparationErrorCode,
} from "./types.ts";

export interface DiskRoutesOptions {
  /** Milliseconds between the stream's heartbeat comments. */
  readonly heartbeatMs?: number;
}

const refusalStatus: Partial<Record<DiskErrorCode, 400 | 404 | 409>> = {
  "label-missing": 400,
  "label-in-use": 409,
  "already-added": 409,
  "not-listed": 409,
  "run-active": 409,
  "browse-open": 409,
  "scrub-running": 409,
  resilvering: 409,
  asleep: 409,
  "read-only": 409,
  "not-applicable": 409,
  "unknown-disk": 404,
  "unknown-pool": 404,
  "unknown-addition": 404,
};

const errorSchemas = { 400: errorBodySchema, 404: errorBodySchema, 409: errorBodySchema } as const;

/** Every other code is a refusal: 409 (devices 0006, platform 0016). */
const preparationStatus: Partial<Record<PreparationErrorCode, 400 | 404 | 502 | 503>> = {
  "invalid-partitions": 400,
  "duplicate-name": 400,
  "label-missing": 400,
  "not-found": 404,
  "wipe-failed": 502,
  "partitions-failed": 502,
  "destroy-failed": 502,
  "helper-unavailable": 503,
};

const preparationErrorSchemas = { ...errorSchemas, 502: errorBodySchema, 503: errorBodySchema } as const;

/** Sends a preparation's refusal or failure as its status and `{code, message}`; anything else is rethrown (500). */
function refusePreparation(reply: FastifyReply, error: unknown): void {
  if (!(error instanceof PreparationError)) throw error;
  void reply.code(preparationStatus[error.code] ?? 409).send({ code: error.code, message: error.message });
}

/** Every other code is a refusal before any host command: 409 (devices 0011). */
const poolDestroyStatus: Partial<Record<PoolDestroyErrorCode, 404 | 502 | 503>> = {
  "not-found": 404,
  "destroy-failed": 502,
  "helper-unavailable": 503,
};

/** Sends Destroy pool's refusal or failure as its status and `{code, message}`; an unknown Pool is `not-found`. */
function refusePoolDestroy(reply: FastifyReply, error: unknown): void {
  if (error instanceof DiskError && error.code === "unknown-pool") {
    void reply.code(404).send(notFoundBody);
    return;
  }
  if (!(error instanceof PoolDestroyError)) throw error;
  void reply.code(poolDestroyStatus[error.code] ?? 409).send({ code: error.code, message: error.message });
}

/** Every other code is a refusal before any host command: 409 (devices 0013). */
const diskRemoveStatus: Partial<Record<DiskRemoveErrorCode, 404 | 502 | 503>> = {
  "not-found": 404,
  "export-failed": 502,
  "helper-unavailable": 503,
};

/** Sends Remove disk's refusal or failure as its status and `{code, message}`; anything else is rethrown (500). */
function refuseDiskRemove(reply: FastifyReply, error: unknown): void {
  if (!(error instanceof DiskRemoveError)) throw error;
  void reply.code(diskRemoveStatus[error.code] ?? 409).send({ code: error.code, message: error.message });
}

/** Every other code is a refusal before any host command: 409 (devices spec). */
const mirrorDiskStatus: Partial<Record<MirrorDiskErrorCode, 404 | 502 | 503>> = {
  "not-found": 404,
  "attach-failed": 502,
  "replace-failed": 502,
  "helper-unavailable": 503,
};

/** Sends a mirror disk flow's refusal or failure as its status and `{code, message}`; anything else is rethrown (500). */
function refuseMirrorDisk(reply: FastifyReply, error: unknown): void {
  if (!(error instanceof MirrorDiskError)) throw error;
  void reply.code(mirrorDiskStatus[error.code] ?? 409).send({ code: error.code, message: error.message });
}

/** Every other code is a refusal before any host command: 409 (platform 0017). */
const poolAdditionStatus: Partial<Record<PoolAdditionErrorCode, 404 | 502 | 503>> = {
  "not-found": 404,
  "export-failed": 502,
  "partition-failed": 502,
  "clear-failed": 502,
  "create-failed": 502,
  "helper-unavailable": 503,
};

/** Sends Add a pool's refusal or failure as its status and `{code, message}`; anything else is rethrown (500). */
function refusePoolAddition(reply: FastifyReply, error: unknown): void {
  if (!(error instanceof PoolAdditionError)) throw error;
  void reply.code(poolAdditionStatus[error.code] ?? 409).send({ code: error.code, message: error.message });
}

/** A pool name outside ZFS's rules is `invalid-name` (devices 0006); anything else as `answerValidation` says. */
function answerPoolsValidation(error: FastifyError, request: FastifyRequest, reply: FastifyReply): void {
  if (error.validation !== undefined && error.validation.some((issue) => issue.instancePath.endsWith("/name"))) {
    void reply.code(400).send({ code: "invalid-name", message: error.message });
    return;
  }
  answerValidation(error, request, reply);
}

/** For the 202 of an operation that continues in the background; it has no body. */
const acceptedSchemas = { 202: z.undefined(), ...errorSchemas } as const;

/** A request that fails validation is a 400 in the shape of every other error here; anything else as `answerRequestError` says. */
function answerValidation(error: FastifyError, _request: FastifyRequest, reply: FastifyReply): void {
  if (error.validation === undefined) answerRequestError(error, reply);
  else void reply.code(400).send({ code: "invalid-request", message: error.message });
}

/** For a request that is done when it answers; it has no body. */
const doneSchemas = { 204: z.undefined(), ...errorSchemas } as const;

/** The body's choices, without the ones left out. */
function sleepOptions(body: SleepDiskBody): ManualSleepOptions {
  return {
    ...(body.endBrowsing === undefined ? {} : { endBrowsing: body.endBrowsing }),
    ...(body.stopScrub === undefined ? {} : { stopScrub: body.stopScrub }),
  };
}

const notFoundBody: ErrorBody = { code: "not-found", message: "Not found." };

/** Sends a refusal the service threw as its status and `{code, message}`; anything else is rethrown (500). */
function refuse(reply: FastifyReply, error: unknown): void {
  if (error instanceof DiskError) {
    const status = refusalStatus[error.code];
    if (status !== undefined) {
      const code =
        error.code === "unknown-disk" || error.code === "unknown-pool" || error.code === "unknown-addition" ? "not-found" : error.code;
      void reply.code(status).send({ code, message: error.message });
      return;
    }
  }
  throw error;
}

/**
 * Starts an operation that outlives the request. The service checks its preconditions before its first await, so a
 * refusal has already rejected the promise by the next macrotask; that is reported, later failures only logged.
 */
async function startInBackground(app: FastifyInstance, operation: Promise<void>): Promise<void> {
  const failure = operation.then(
    () => undefined,
    (error: unknown) => ({ error }),
  );
  const early = await Promise.race([
    failure,
    new Promise<undefined>((resolve) => {
      setImmediate(() => {
        resolve(undefined);
      });
    }),
  ]);
  if (early !== undefined) throw early.error;
  void failure.then((late) => {
    if (late !== undefined) app.log.error({ err: late.error }, "A background disk operation failed.");
  });
}

function frame(event: DiskEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/** The disks and pools routes, from their contracts. All sit under `/api`, so the session guard and the CSRF check cover them. */
export function registerDiskRoutes(app: FastifyInstance, disks: DiskDevices, options: DiskRoutesOptions = {}): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const heartbeatMs = options.heartbeatMs ?? DISK_EVENTS_HEARTBEAT_MS;
  const closers = new Set<() => void>();
  // Runs before the server stops listening, so open streams do not hold the shutdown.
  app.addHook("onClose", () => {
    for (const close of closers) close();
  });

  typed.route({
    method: diskEventsRoute.method,
    url: diskEventsRoute.path,
    handler: (request, reply) => {
      reply.hijack();
      const { raw } = reply;
      raw.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      });
      const send = (event: DiskEvent): void => {
        if (!raw.writableEnded) raw.write(frame(event));
      };
      const sendDisk = (diskId: string): void => {
        const disk = disks.get(diskId);
        if (disk !== null) send({ type: "disk.state", disk });
      };
      // Subscribe first, so a change while the snapshot is written is not lost.
      const stops = [
        disks.onStateChange((state) => {
          sendDisk(state.diskId);
        }),
        disks.onDiskRemoved((diskId) => {
          send({ type: "disk.removed", diskId });
        }),
        disks.onAdditionChange((addition) => {
          send({ type: "disk.addition", addition });
        }),
        disks.preparations.onChange((preparation) => {
          send({ type: "disk.preparation", preparation });
        }),
      ];
      raw.write(": connected\n\n");
      for (const summary of disks.list()) sendDisk(summary.id);
      const timer = setInterval(() => {
        if (!raw.writableEnded) raw.write(": heartbeat\n\n");
      }, heartbeatMs);
      const cleanup = (): void => {
        clearInterval(timer);
        for (const stop of stops) stop();
        closers.delete(close);
      };
      const close = (): void => {
        cleanup();
        if (!raw.writableEnded) raw.end();
      };
      closers.add(close);
      raw.on("close", cleanup);
      request.raw.on("close", cleanup);
    },
  });

  typed.route({
    method: listDisksRoute.method,
    url: listDisksRoute.path,
    schema: { response: { 200: diskListSchema } },
    handler: () => ({ disks: disks.list() }),
  });

  typed.route({
    method: getDiskRoute.method,
    url: getDiskRoute.path,
    schema: { params: diskIdParamsSchema, response: { 200: diskDetailSchema, ...errorSchemas } },
    errorHandler: answerValidation,
    handler: (request, reply) => {
      const disk = disks.get(request.params.diskId);
      if (disk !== null) return disk;
      void reply.code(404).send(notFoundBody);
      return undefined;
    },
  });

  typed.route({
    method: getDiskLayoutRoute.method,
    url: getDiskLayoutRoute.path,
    schema: { params: diskIdParamsSchema, response: { 200: getDiskLayoutRoute.response, ...errorSchemas } },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      const layout = await disks.layout(request.params.diskId, {
        onUnreadable: (error) => {
          request.log.warn({ err: error }, "A disk's layout could not be read.");
        },
      });
      if (layout !== null) return layout;
      void reply.code(404).send(notFoundBody);
      return undefined;
    },
  });

  typed.route({
    method: updateDiskRoute.method,
    url: updateDiskRoute.path,
    schema: { params: diskIdParamsSchema, body: updateDiskRoute.body, response: { 200: diskDetailSchema, ...errorSchemas } },
    errorHandler: answerValidation,
    handler: (request, reply) => {
      try {
        return disks.updateSettings(request.params.diskId, request.body);
      } catch (error) {
        refuse(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: listUsbDisksRoute.method,
    url: listUsbDisksRoute.path,
    schema: { response: { 200: listUsbDisksRoute.response } },
    handler: async () => ({ devices: await disks.listUsbDisks() }),
  });

  typed.route({
    method: startAdditionRoute.method,
    url: startAdditionRoute.path,
    schema: { body: startAdditionRoute.body, response: { 202: startAdditionRoute.response, ...errorSchemas } },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        const additionId = await disks.startAddition(request.body);
        void reply.code(202).send({ additionId });
        return undefined;
      } catch (error) {
        refuse(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: getAdditionRoute.method,
    url: getAdditionRoute.path,
    schema: { params: additionIdParamsSchema, response: { 200: diskAdditionSchema, ...errorSchemas } },
    errorHandler: answerValidation,
    handler: (request, reply) => {
      const addition = disks.getAddition(request.params.additionId);
      if (addition !== null) return addition;
      void reply.code(404).send(notFoundBody);
      return undefined;
    },
  });

  typed.route({
    method: confirmAdditionRoute.method,
    url: confirmAdditionRoute.path,
    schema: { params: additionIdParamsSchema, response: acceptedSchemas },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        await startInBackground(app, disks.confirmAddition(request.params.additionId));
        void reply.code(202).send(undefined);
        return undefined;
      } catch (error) {
        refuse(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: wakeDiskRoute.method,
    url: wakeDiskRoute.path,
    schema: { params: diskIdParamsSchema, response: acceptedSchemas },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        await startInBackground(app, disks.wake(request.params.diskId));
        void reply.code(202).send(undefined);
        return undefined;
      } catch (error) {
        refuse(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: sleepDiskRoute.method,
    url: sleepDiskRoute.path,
    schema: { params: diskIdParamsSchema, body: sleepDiskRoute.body, response: acceptedSchemas },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        await startInBackground(app, disks.sleep(request.params.diskId, sleepOptions(request.body)));
        void reply.code(202).send(undefined);
        return undefined;
      } catch (error) {
        refuse(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: wakePoolRoute.method,
    url: wakePoolRoute.path,
    schema: { params: poolIdParamsSchema, response: acceptedSchemas },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        await startInBackground(app, disks.wakePool(request.params.poolId));
        void reply.code(202).send(undefined);
        return undefined;
      } catch (error) {
        refuse(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: sleepPoolRoute.method,
    url: sleepPoolRoute.path,
    schema: { params: poolIdParamsSchema, body: sleepPoolRoute.body, response: acceptedSchemas },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        await startInBackground(app, disks.sleepPool(request.params.poolId, sleepOptions(request.body)));
        void reply.code(202).send(undefined);
        return undefined;
      } catch (error) {
        refuse(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: getPoolRoute.method,
    url: getPoolRoute.path,
    schema: { params: poolIdParamsSchema, response: { 200: getPoolRoute.response, ...errorSchemas } },
    errorHandler: answerValidation,
    handler: (request, reply) => {
      const pool = disks.getPool(request.params.poolId);
      if (pool !== null) return pool;
      void reply.code(404).send(notFoundBody);
      return undefined;
    },
  });

  typed.route({
    method: getPoolStatusRoute.method,
    url: getPoolStatusRoute.path,
    schema: { params: poolIdParamsSchema, response: { 200: getPoolStatusRoute.response, ...errorSchemas } },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        return { status: await disks.poolStatus(request.params.poolId) };
      } catch (error) {
        refuse(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: scrubPoolRoute.method,
    url: scrubPoolRoute.path,
    schema: { params: poolIdParamsSchema, body: scrubPoolRoute.body, response: doneSchemas },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        await disks.scrubPool(request.params.poolId, request.body.action);
        void reply.code(204).send(undefined);
        return undefined;
      } catch (error) {
        refuse(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: exportPoolRoute.method,
    url: exportPoolRoute.path,
    schema: { params: poolIdParamsSchema, body: exportPoolRoute.body, response: acceptedSchemas },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        await startInBackground(app, disks.exportPool(request.params.poolId, sleepOptions(request.body)));
        void reply.code(202).send(undefined);
        return undefined;
      } catch (error) {
        refuse(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: importAnywayRoute.method,
    url: importAnywayRoute.path,
    schema: { params: poolIdParamsSchema, body: importAnywayRoute.body, response: acceptedSchemas },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        await startInBackground(app, disks.importAnyway(request.params.poolId, request.body));
        void reply.code(202).send(undefined);
        return undefined;
      } catch (error) {
        refuse(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: openReadOnlyRoute.method,
    url: openReadOnlyRoute.path,
    schema: { params: poolIdParamsSchema, body: openReadOnlyRoute.body, response: acceptedSchemas },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        await startInBackground(app, disks.openPoolReadOnly(request.params.poolId, request.body));
        void reply.code(202).send(undefined);
        return undefined;
      } catch (error) {
        refuse(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: destroyPoolRoute.method,
    url: destroyPoolRoute.path,
    schema: {
      params: poolIdParamsSchema,
      body: destroyPoolRoute.body,
      response: { 200: destroyPoolRoute.response, ...preparationErrorSchemas },
    },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        return await disks.destroyPool(request.params.poolId, request.body.confirmation);
      } catch (error) {
        refusePoolDestroy(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: removeDiskRoute.method,
    url: removeDiskRoute.path,
    schema: { params: diskIdParamsSchema, response: { 200: removeDiskRoute.response, ...preparationErrorSchemas } },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        return await disks.removeDisk(request.params.diskId);
      } catch (error) {
        refuseDiskRemove(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: confirmPortRoute.method,
    url: confirmPortRoute.path,
    schema: { params: diskIdParamsSchema, body: confirmPortRoute.body, response: acceptedSchemas },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        await startInBackground(app, disks.confirmPort(request.params.diskId, request.body.busId));
        void reply.code(202).send(undefined);
        return undefined;
      } catch (error) {
        refuse(reply, error);
        return undefined;
      }
    },
  });

  registerPreparationRoutes(app, disks);
  registerMirrorDiskRoutes(app, disks);
  registerPoolAdditionRoutes(app, disks);
}

/** Add a pool's routes (platform 0017), from their contracts. */
function registerPoolAdditionRoutes(app: FastifyInstance, disks: DiskDevices): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const { poolAdditions } = disks;

  typed.route({
    method: getPoolSpaceRoute.method,
    url: getPoolSpaceRoute.path,
    schema: { params: diskIdParamsSchema, response: { 200: getPoolSpaceRoute.response, ...preparationErrorSchemas } },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        return await poolAdditions.space(request.params.diskId);
      } catch (error) {
        refusePoolAddition(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: startPoolAdditionRoute.method,
    url: startPoolAdditionRoute.path,
    schema: {
      params: diskIdParamsSchema,
      body: startPoolAdditionRoute.body,
      response: { 202: startPoolAdditionRoute.response, ...preparationErrorSchemas },
    },
    errorHandler: answerPoolsValidation,
    handler: async (request, reply) => {
      try {
        const addition = await poolAdditions.start(request.params.diskId, request.body);
        void reply.code(202).send(addition);
        return undefined;
      } catch (error) {
        refusePoolAddition(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: getPoolAdditionRoute.method,
    url: getPoolAdditionRoute.path,
    schema: { params: poolAdditionParamsSchema, response: { 200: getPoolAdditionRoute.response, ...errorSchemas } },
    errorHandler: answerValidation,
    handler: (request, reply) => {
      const addition = poolAdditions.get(request.params.additionId);
      if (addition !== null) return addition;
      void reply.code(404).send(notFoundBody);
      return undefined;
    },
  });
}

/** Add a mirror disk and Replace a mirror disk's routes (devices spec), from their contracts. */
function registerMirrorDiskRoutes(app: FastifyInstance, disks: DiskDevices): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const { mirrorDisks } = disks;

  typed.route({
    method: getMirrorDiskRoute.method,
    url: getMirrorDiskRoute.path,
    schema: {
      params: poolIdParamsSchema,
      querystring: getMirrorDiskRoute.query,
      response: { 200: getMirrorDiskRoute.response, ...preparationErrorSchemas },
    },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        return await mirrorDisks.get(request.params.poolId, request.query);
      } catch (error) {
        refuseMirrorDisk(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: startMirrorDiskRoute.method,
    url: startMirrorDiskRoute.path,
    schema: {
      params: poolIdParamsSchema,
      body: startMirrorDiskRoute.body,
      response: { 200: startMirrorDiskRoute.response, ...preparationErrorSchemas },
    },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        return await mirrorDisks.start(request.params.poolId, request.body);
      } catch (error) {
        refuseMirrorDisk(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: leaveMirrorDiskRoute.method,
    url: leaveMirrorDiskRoute.path,
    schema: { params: poolIdParamsSchema, response: doneSchemas },
    errorHandler: answerValidation,
    handler: (request, reply) => {
      mirrorDisks.leave(request.params.poolId);
      void reply.code(204).send(undefined);
      return undefined;
    },
  });

  typed.route({
    method: attachMirrorDiskRoute.method,
    url: attachMirrorDiskRoute.path,
    schema: {
      params: poolIdParamsSchema,
      body: attachMirrorDiskRoute.body,
      response: { 200: attachMirrorDiskRoute.response, ...preparationErrorSchemas },
    },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        return await mirrorDisks.attach(request.params.poolId, request.body.busId);
      } catch (error) {
        refuseMirrorDisk(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: replaceMirrorDiskRoute.method,
    url: replaceMirrorDiskRoute.path,
    schema: {
      params: poolIdParamsSchema,
      body: replaceMirrorDiskRoute.body,
      response: { 200: replaceMirrorDiskRoute.response, ...preparationErrorSchemas },
    },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        return await mirrorDisks.replace(request.params.poolId, request.body);
      } catch (error) {
        refuseMirrorDisk(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: markMirrorDiskLostRoute.method,
    url: markMirrorDiskLostRoute.path,
    schema: { params: poolMemberParamsSchema, response: doneSchemas },
    errorHandler: answerValidation,
    handler: (request, reply) => {
      try {
        mirrorDisks.markLost(request.params.poolId, request.params.vdevGuid);
      } catch (error) {
        if (!(error instanceof MirrorDiskLostError)) throw error;
        void reply.code(error.code === "not-found" ? 404 : 409).send({ code: error.code, message: error.message });
        return undefined;
      }
      void reply.code(204).send(undefined);
      return undefined;
    },
  });
}

/** Prepare a disk's routes (devices 0006), from their contracts. */
function registerPreparationRoutes(app: FastifyInstance, disks: DiskDevices): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const { preparations } = disks;

  typed.route({
    method: listPreparationCandidatesRoute.method,
    url: listPreparationCandidatesRoute.path,
    schema: { response: { 200: listPreparationCandidatesRoute.response, ...preparationErrorSchemas } },
    handler: async (_request, reply) => {
      try {
        return { candidates: await preparations.candidates() };
      } catch (error) {
        refusePreparation(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: getPreparationRoute.method,
    url: getPreparationRoute.path,
    schema: { params: preparationParamsSchema, response: { 200: getPreparationRoute.response, ...preparationErrorSchemas } },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        return await preparations.get(request.params.busId);
      } catch (error) {
        refusePreparation(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: wipeDiskRoute.method,
    url: wipeDiskRoute.path,
    schema: {
      params: preparationParamsSchema,
      body: wipeDiskRoute.body,
      response: { 200: wipeDiskRoute.response, ...preparationErrorSchemas },
    },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        return await preparations.wipe(request.params.busId, request.body);
      } catch (error) {
        refusePreparation(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: writePartitionsRoute.method,
    url: writePartitionsRoute.path,
    schema: {
      params: preparationParamsSchema,
      body: writePartitionsRoute.body,
      response: { 200: writePartitionsRoute.response, ...preparationErrorSchemas },
    },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        return await preparations.writePartitions(request.params.busId, request.body);
      } catch (error) {
        refusePreparation(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: backToPartitionsRoute.method,
    url: backToPartitionsRoute.path,
    schema: {
      params: preparationParamsSchema,
      body: backToPartitionsRoute.body,
      response: { 200: backToPartitionsRoute.response, ...preparationErrorSchemas },
    },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        return await preparations.backToPartitions(request.params.busId);
      } catch (error) {
        refusePreparation(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: createPoolsRoute.method,
    url: createPoolsRoute.path,
    schema: {
      params: preparationParamsSchema,
      body: createPoolsRoute.body,
      response: { 200: createPoolsRoute.response, ...preparationErrorSchemas },
    },
    errorHandler: answerPoolsValidation,
    handler: async (request, reply) => {
      try {
        return await preparations.createPools(request.params.busId, request.body);
      } catch (error) {
        refusePreparation(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: destroyPreparedPoolRoute.method,
    url: destroyPreparedPoolRoute.path,
    schema: {
      params: preparationParamsSchema,
      body: destroyPreparedPoolRoute.body,
      response: { 200: destroyPreparedPoolRoute.response, ...preparationErrorSchemas },
    },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        return await preparations.destroyPool(request.params.busId, request.body);
      } catch (error) {
        refusePreparation(reply, error);
        return undefined;
      }
    },
  });

  typed.route({
    method: addPreparedDiskRoute.method,
    url: addPreparedDiskRoute.path,
    schema: {
      params: preparationParamsSchema,
      body: addPreparedDiskRoute.body,
      response: { 202: addPreparedDiskRoute.response, ...preparationErrorSchemas },
    },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        const preparation = await preparations.add(request.params.busId, request.body);
        void reply.code(202).send(preparation);
        return undefined;
      } catch (error) {
        refusePreparation(reply, error);
        return undefined;
      }
    },
  });
}
