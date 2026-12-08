import { createZvolRoute, destroyZvolRoute, errorBodySchema, poolIdParamsSchema, resizeZvolRoute } from "@notlost/contracts";
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { answerRequestError } from "../../request-error.ts";
import { ZvolError, type ZvolService, type ZvolServiceErrorCode } from "./types.ts";

/** Every other code is a refusal: 409 (devices 0010). */
const refusalStatus: Partial<Record<ZvolServiceErrorCode, 404 | 502 | 503>> = {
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
  if (!(error instanceof ZvolError)) throw error;
  void reply.code(refusalStatus[error.code] ?? 409).send({ code: error.code, message: error.message });
  return undefined;
}

/** The zvol routes, from their contracts. All sit under `/api`, so the session guard and the CSRF check cover them. */
export function registerZvolRoutes(app: FastifyInstance, zvols: ZvolService): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.route({
    method: createZvolRoute.method,
    url: createZvolRoute.path,
    schema: { params: poolIdParamsSchema, body: createZvolRoute.body, response: doneSchemas },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        await zvols.create(request.params.poolId, request.body);
        void reply.code(204).send(undefined);
        return undefined;
      } catch (error) {
        return refuse(reply, error);
      }
    },
  });

  typed.route({
    method: resizeZvolRoute.method,
    url: resizeZvolRoute.path,
    schema: { params: poolIdParamsSchema, body: resizeZvolRoute.body, response: doneSchemas },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        await zvols.resize(request.params.poolId, request.body);
        void reply.code(204).send(undefined);
        return undefined;
      } catch (error) {
        return refuse(reply, error);
      }
    },
  });

  typed.route({
    method: destroyZvolRoute.method,
    url: destroyZvolRoute.path,
    schema: { params: poolIdParamsSchema, body: destroyZvolRoute.body, response: doneSchemas },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        await zvols.destroy(request.params.poolId, request.body);
        void reply.code(204).send(undefined);
        return undefined;
      } catch (error) {
        return refuse(reply, error);
      }
    },
  });
}
