import {
  createSnapshotRoute,
  poolIdParamsSchema,
  errorBodySchema,
  getRetentionRoute,
  listDatasetsRoute,
  listSnapshotsRoute,
  previewRetentionRoute,
  previewSnapshotRemovalRoute,
  protectSnapshotsRoute,
  removeSnapshotsRoute,
  saveDatasetRetentionRoute,
  saveRetentionRoute,
  unprotectSnapshotsRoute,
  type SnapshotNamesBody,
} from "@notlost/contracts";
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { answerRequestError } from "../../request-error.ts";
import { SnapshotError, type SnapshotService, type SnapshotServiceErrorCode } from "./types.ts";

type ErrorStatus = 400 | 404 | 409 | 502 | 503;

/** Every other code is a Pool that isn't usable now, such as `locked`: 409. */
const refusalStatus: Partial<Record<SnapshotServiceErrorCode, ErrorStatus>> = {
  "invalid-request": 400,
  "root-dataset": 400,
  "not-found": 404,
  "dataset-not-found": 404,
  "zfs-failed": 502,
  "helper-unavailable": 503,
};

const errorSchemas = {
  400: errorBodySchema,
  404: errorBodySchema,
  409: errorBodySchema,
  502: errorBodySchema,
  503: errorBodySchema,
} as const;

/** A request that fails validation is a 400 in the shape of every other error here; anything else as `answerRequestError` says. */
function answerValidation(error: FastifyError, _request: FastifyRequest, reply: FastifyReply): void {
  if (error.validation === undefined) answerRequestError(error, reply);
  else void reply.code(400).send({ code: "invalid-request", message: error.message });
}

/** Sends a refusal the service threw as its status and `{code, message}`; anything else is rethrown (500). */
function refuse(reply: FastifyReply, error: unknown): undefined {
  if (!(error instanceof SnapshotError)) throw error;
  void reply.code(refusalStatus[error.code] ?? 409).send({ code: error.code, message: error.message });
  return undefined;
}

/** The snapshot and retention routes, from their contracts. All sit under `/api`, so the session guard and the CSRF check cover them. */
export function registerSnapshotRoutes(app: FastifyInstance, snapshots: SnapshotService): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.route({
    method: listDatasetsRoute.method,
    url: listDatasetsRoute.path,
    schema: { params: poolIdParamsSchema, response: { 200: listDatasetsRoute.response, ...errorSchemas } },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        return { datasets: await snapshots.listDatasets(request.params.poolId) };
      } catch (error) {
        return refuse(reply, error);
      }
    },
  });

  typed.route({
    method: listSnapshotsRoute.method,
    url: listSnapshotsRoute.path,
    schema: {
      params: poolIdParamsSchema,
      querystring: listSnapshotsRoute.query,
      response: { 200: listSnapshotsRoute.response, ...errorSchemas },
    },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        const { dataset } = request.query;
        return await snapshots.list(request.params.poolId, dataset === undefined ? {} : { dataset });
      } catch (error) {
        return refuse(reply, error);
      }
    },
  });

  typed.route({
    method: createSnapshotRoute.method,
    url: createSnapshotRoute.path,
    schema: {
      params: poolIdParamsSchema,
      body: createSnapshotRoute.body,
      response: { 201: createSnapshotRoute.response, ...errorSchemas },
    },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        const created = await snapshots.create(request.params.poolId, request.body);
        void reply.code(201).send(created);
        return undefined;
      } catch (error) {
        return refuse(reply, error);
      }
    },
  });

  typed.route({
    method: previewSnapshotRemovalRoute.method,
    url: previewSnapshotRemovalRoute.path,
    schema: {
      params: poolIdParamsSchema,
      body: previewSnapshotRemovalRoute.body,
      response: { 200: previewSnapshotRemovalRoute.response, ...errorSchemas },
    },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        return await snapshots.previewRemoval(request.params.poolId, request.body);
      } catch (error) {
        return refuse(reply, error);
      }
    },
  });

  const perTarget = [
    [removeSnapshotsRoute, (poolId: string, body: SnapshotNamesBody) => snapshots.remove(poolId, body)],
    [protectSnapshotsRoute, (poolId: string, body: SnapshotNamesBody) => snapshots.protect(poolId, body)],
    [unprotectSnapshotsRoute, (poolId: string, body: SnapshotNamesBody) => snapshots.unprotect(poolId, body)],
  ] as const;
  for (const [route, act] of perTarget) {
    typed.route({
      method: route.method,
      url: route.path,
      schema: { params: poolIdParamsSchema, body: route.body, response: { 200: route.response, ...errorSchemas } },
      errorHandler: answerValidation,
      handler: async (request, reply) => {
        try {
          return { results: await act(request.params.poolId, request.body) };
        } catch (error) {
          return refuse(reply, error);
        }
      },
    });
  }

  typed.route({
    method: getRetentionRoute.method,
    url: getRetentionRoute.path,
    schema: { params: poolIdParamsSchema, response: { 200: getRetentionRoute.response, ...errorSchemas } },
    errorHandler: answerValidation,
    handler: (request, reply) => {
      try {
        return snapshots.retention.get(request.params.poolId);
      } catch (error) {
        return refuse(reply, error);
      }
    },
  });

  typed.route({
    method: saveRetentionRoute.method,
    url: saveRetentionRoute.path,
    schema: { params: poolIdParamsSchema, body: saveRetentionRoute.body, response: { 200: saveRetentionRoute.response, ...errorSchemas } },
    errorHandler: answerValidation,
    handler: (request, reply) => {
      const { confirmLowering, ...policy } = request.body;
      try {
        return snapshots.retention.save(request.params.poolId, policy, confirmLowering === undefined ? {} : { confirmLowering });
      } catch (error) {
        return refuse(reply, error);
      }
    },
  });

  typed.route({
    method: saveDatasetRetentionRoute.method,
    url: saveDatasetRetentionRoute.path,
    schema: {
      params: poolIdParamsSchema,
      body: saveDatasetRetentionRoute.body,
      response: { 200: saveDatasetRetentionRoute.response, ...errorSchemas },
    },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      const { dataset, policy, confirmLowering } = request.body;
      try {
        return await snapshots.retention.saveDataset(
          request.params.poolId,
          dataset,
          policy,
          confirmLowering === undefined ? {} : { confirmLowering },
        );
      } catch (error) {
        return refuse(reply, error);
      }
    },
  });

  typed.route({
    method: previewRetentionRoute.method,
    url: previewRetentionRoute.path,
    schema: {
      params: poolIdParamsSchema,
      body: previewRetentionRoute.body,
      response: { 200: previewRetentionRoute.response, ...errorSchemas },
    },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        return await snapshots.retention.preview(request.params.poolId, request.body);
      } catch (error) {
        return refuse(reply, error);
      }
    },
  });
}
