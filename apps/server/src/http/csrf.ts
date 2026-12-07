import { errorBodySchema } from "@notlost/contracts";
import type { FastifyRequest } from "fastify";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
export const REQUEST_HEADER = "x-notlost-request";

export const forbiddenRequestBody = errorBodySchema.parse({
  code: "forbidden-request",
  message: "This request did not come from NotLost.",
});

function isSameOrigin(request: FastifyRequest): boolean {
  const { origin } = request.headers;
  if (origin === undefined) return request.headers["sec-fetch-site"] === "same-origin";
  try {
    return new URL(origin).host === request.headers.host;
  } catch {
    return false;
  }
}

/** Whether a request may change something: same origin, and sent by our own web app (a custom header a cross-site form can't add). */
export function passesCsrfCheck(request: FastifyRequest): boolean {
  if (SAFE_METHODS.has(request.method)) return true;
  return isSameOrigin(request) && request.headers[REQUEST_HEADER] === "1";
}
