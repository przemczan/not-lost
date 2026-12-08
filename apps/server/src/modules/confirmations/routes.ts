import { errorBodySchema, issueConfirmationRoute } from "@notlost/contracts";
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { answerRequestError } from "../../request-error.ts";
import { ConfirmationError, type ConfirmationErrorCode, type ConfirmationService } from "./confirmation-service.ts";

/** Every other code is a refusal: 409 (platform 0016). */
const refusalStatus: Partial<Record<ConfirmationErrorCode, 400 | 404 | 502 | 503>> = {
  "invalid-request": 400,
  "not-found": 404,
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

/** `POST /api/confirmations`. Under `/api`, so the session guard and the CSRF check cover it. */
export function registerConfirmationRoutes(app: FastifyInstance, confirmations: ConfirmationService): void {
  app.withTypeProvider<ZodTypeProvider>().route({
    method: issueConfirmationRoute.method,
    url: issueConfirmationRoute.path,
    schema: { body: issueConfirmationRoute.body, response: { 200: issueConfirmationRoute.response, ...errorSchemas } },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        return await confirmations.issue(request.body);
      } catch (error) {
        if (!(error instanceof ConfirmationError)) throw error;
        void reply.code(refusalStatus[error.code] ?? 409).send({ code: error.code, message: error.message });
        return undefined;
      }
    },
  });
}
