import { createDatasetRoute, destroyDatasetRoute, errorBodySchema, poolIdParamsSchema, renameDatasetRoute } from "@notlost/contracts";
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { answerRequestError } from "../../request-error.ts";
import { DatasetError, type DatasetService, type DatasetServiceErrorCode } from "./types.ts";

type ErrorStatus = 404 | 409 | 502 | 503;

/** Every other code is a refusal: 409 (devices 0008). */
const refusalStatus: Partial<Record<DatasetServiceErrorCode, ErrorStatus>> = {
  "not-found": 404,
  "zfs-failed": 502,
  "helper-unavailable": 503,
};

const doneSchemas = {
  204: z.undefined(),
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
  if (!(error instanceof DatasetError)) throw error;
  void reply.code(refusalStatus[error.code] ?? 409).send({ code: error.code, message: error.message });
  return undefined;
}

/** The dataset routes, from their contracts. All sit under `/api`, so the session guard and the CSRF check cover them. */
export function registerDatasetRoutes(app: FastifyInstance, datasets: DatasetService): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.route({
    method: createDatasetRoute.method,
    url: createDatasetRoute.path,
    schema: { params: poolIdParamsSchema, body: createDatasetRoute.body, response: doneSchemas },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        await datasets.create(request.params.poolId, request.body);
        void reply.code(204).send(undefined);
        return undefined;
      } catch (error) {
        return refuse(reply, error);
      }
    },
  });

  typed.route({
    method: renameDatasetRoute.method,
    url: renameDatasetRoute.path,
    schema: { params: poolIdParamsSchema, body: renameDatasetRoute.body, response: doneSchemas },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        await datasets.rename(request.params.poolId, request.body);
        void reply.code(204).send(undefined);
        return undefined;
      } catch (error) {
        return refuse(reply, error);
      }
    },
  });

  typed.route({
    method: destroyDatasetRoute.method,
    url: destroyDatasetRoute.path,
    schema: { params: poolIdParamsSchema, body: destroyDatasetRoute.body, response: doneSchemas },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        await datasets.destroy(request.params.poolId, request.body);
        void reply.code(204).send(undefined);
        return undefined;
      } catch (error) {
        return refuse(reply, error);
      }
    },
  });
}
