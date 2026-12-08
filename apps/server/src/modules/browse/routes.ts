import {
  browseTargetQuerySchema,
  poolIdParamsSchema,
  downloadFileRoute,
  endBrowseSessionRoute,
  errorBodySchema,
  listFilesRoute,
} from "@notlost/contracts";
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { answerRequestError } from "../../request-error.ts";
import { sendDownload } from "./download.ts";
import { browseErrorStatus } from "./errors.ts";
import { BrowseError, type BrowseService } from "./types.ts";

const errorSchemas = {
  400: errorBodySchema,
  404: errorBodySchema,
  409: errorBodySchema,
  502: errorBodySchema,
  503: errorBodySchema,
  504: errorBodySchema,
} as const;

const isPathProblem = (issue: { readonly instancePath?: string }): boolean => issue.instancePath === "/path";

/**
 * A request that fails validation is a 400 in the shape of every other error here: `invalid-path` when the path is the
 * problem. Anything else as `answerRequestError` says.
 */
function answerValidation(error: FastifyError, _request: FastifyRequest, reply: FastifyReply): void {
  if (error.validation === undefined) {
    answerRequestError(error, reply);
    return;
  }
  const code = error.validation.some(isPathProblem) ? "invalid-path" : "invalid-request";
  const message = code === "invalid-path" ? "The path must be relative, without empty, . or .. parts and without NUL." : error.message;
  void reply.code(400).send({ code, message });
}

/** Sends a refusal the service threw as its status and `{code, message}`; anything else is rethrown (500). */
function refuse(reply: FastifyReply, error: unknown): undefined {
  if (!(error instanceof BrowseError)) throw error;
  void reply.code(browseErrorStatus[error.code]).send({ code: error.code, message: error.message });
  return undefined;
}

/** The browse routes, from their contracts. All sit under `/api`, so the session guard and the CSRF check cover them. */
export function registerBrowseRoutes(app: FastifyInstance, browse: BrowseService): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.route({
    method: listFilesRoute.method,
    url: listFilesRoute.path,
    schema: { params: poolIdParamsSchema, querystring: listFilesRoute.query, response: { 200: listFilesRoute.response, ...errorSchemas } },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        return await browse.listFiles(request.params.poolId, request.query);
      } catch (error) {
        return refuse(reply, error);
      }
    },
  });

  typed.route({
    method: [...downloadFileRoute.method],
    url: downloadFileRoute.path,
    // Fastify would add its own HEAD for the GET; this route answers HEAD itself, without reading the file.
    exposeHeadRoute: false,
    schema: { params: poolIdParamsSchema, querystring: browseTargetQuerySchema, response: errorSchemas },
    errorHandler: answerValidation,
    handler: async (request, reply) => {
      try {
        await sendDownload(browse, request, reply, request.params.poolId, request.query);
        return undefined;
      } catch (error) {
        return refuse(reply, error);
      }
    },
  });

  typed.route({
    method: endBrowseSessionRoute.method,
    url: endBrowseSessionRoute.path,
    schema: { params: poolIdParamsSchema, response: { 204: z.undefined(), ...errorSchemas } },
    errorHandler: answerValidation,
    handler: (request, reply) => {
      try {
        browse.endBrowsing(request.params.poolId);
        void reply.code(204).send();
        return undefined;
      } catch (error) {
        return refuse(reply, error);
      }
    },
  });
}
