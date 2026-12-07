import { isAbsolute, relative, sep } from "node:path";
import fastifyStatic from "@fastify/static";
import { errorBodySchema, type ErrorBody } from "@notlost/contracts";
import type { FastifyInstance } from "fastify";
import { isApiPath } from "./api-path.ts";

const INDEX = "index.html";
const IMMUTABLE = "public, max-age=31536000, immutable";
const NO_CACHE = "no-cache";

/** Vite's content-hashed build output is safe to cache forever. */
function isHashedAsset(webRoot: string, file: string): boolean {
  const path = relative(webRoot, file);
  return !isAbsolute(path) && path.startsWith(`assets${sep}`);
}

const notFoundBody: ErrorBody = errorBodySchema.parse({ code: "not-found", message: "Not found." });

/**
 * Serves the built web app from `webRoot` (when given) and answers what no route matched: a
 * GET or HEAD outside `/api` gets `index.html` for the client router, everything else a 404 JSON
 * error body. A missing file under `/assets/` is a stale build, so it stays a 404.
 */
export async function registerWebAndNotFound(app: FastifyInstance, webRoot: string | undefined): Promise<void> {
  if (webRoot !== undefined) {
    await app.register(fastifyStatic, {
      root: webRoot,
      prefix: "/",
      wildcard: true,
      index: [INDEX],
      list: false,
      redirect: false,
      dotfiles: "ignore",
      cacheControl: false,
      setHeaders: (reply, file) => {
        reply.header("cache-control", isHashedAsset(webRoot, file) ? IMMUTABLE : NO_CACHE);
      },
    });
  }
  app.setNotFoundHandler(async (request, reply) => {
    const readOnly = request.method === "GET" || request.method === "HEAD";
    if (webRoot !== undefined && readOnly && !isApiPath(request.url) && !request.url.startsWith("/assets/")) {
      return reply.header("cache-control", NO_CACHE).sendFile(INDEX);
    }
    return reply.code(404).send(notFoundBody);
  });
}
