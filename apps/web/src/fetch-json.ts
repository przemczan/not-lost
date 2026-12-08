import { errorBodySchema, type ErrorBody } from "@notlost/contracts";
import type { z } from "zod";

/** A request that came back with a status outside 200–299. */
export class ApiError extends Error {
  override readonly name = "ApiError";
  readonly status: number;
  /** The parsed error body, when the server sent one. */
  readonly body: ErrorBody | undefined;
  /** The whole parsed JSON, for the extra fields some errors carry (`triesLeft`, `pausedUntil`). */
  readonly payload: unknown;

  constructor(status: number, payload?: unknown) {
    const parsed = errorBodySchema.loose().safeParse(payload);
    super(parsed.success ? parsed.data.message : `The server answered ${status}.`);
    this.status = status;
    this.payload = payload;
    this.body = parsed.success
      ? {
          code: parsed.data.code,
          message: parsed.data.message,
          ...(parsed.data.property === undefined ? {} : { property: parsed.data.property }),
        }
      : undefined;
  }
}

type SignedOutHandler = () => void;

let signedOutHandler: SignedOutHandler | null = null;

/**
 * Registers what happens when the server says the session is gone (401 `signed-out`); the app sets it
 * once its router and cache exist. Returns a function that removes it.
 */
export function onSignedOut(handler: SignedOutHandler): () => void {
  signedOutHandler = handler;
  return () => {
    if (signedOutHandler === handler) signedOutHandler = null;
  };
}

export type WriteMethod = "POST" | "PUT" | "PATCH" | "DELETE";

async function readPayload(response: Response): Promise<unknown> {
  if (response.status === 204) return undefined;
  const text = await response.text();
  if (text === "") return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

async function request(url: string, init: RequestInit): Promise<unknown> {
  const response = await fetch(url, { credentials: "same-origin", ...init });
  const payload = await readPayload(response);
  if (!response.ok) {
    const error = new ApiError(response.status, payload);
    if (response.status === 401 && error.body?.code === "signed-out") signedOutHandler?.();
    throw error;
  }
  return payload;
}

/** GETs `url` and parses the JSON answer with `schema`, so a body that doesn't match the contract is an error. */
export async function fetchJson<Schema extends z.ZodType>(schema: Schema, url: string): Promise<z.output<Schema>> {
  return schema.parse(await request(url, { headers: { Accept: "application/json" } }));
}

/**
 * Sends a write (`POST`, `PUT`, `PATCH`, `DELETE`) with the header every write carries, and
 * resolves when the server answers with a success status. A 204 has no body to read.
 */
export async function sendJson(method: WriteMethod, url: string, body?: unknown): Promise<void> {
  await request(url, writeInit(method, body));
}

/**
 * A write's request. It declares a JSON body only when it sends one: the server refuses an empty body declared as
 * JSON, and a write such as Wake has none.
 */
function writeInit(method: WriteMethod, body: unknown): RequestInit {
  const headers = { Accept: "application/json", "X-NotLost-Request": "1" };
  if (body === undefined) return { method, headers };
  return { method, headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

/** Like `sendJson`, for a write whose answer has a body: parses it with `schema`. */
export async function sendJsonFor<Schema extends z.ZodType>(
  schema: Schema,
  method: WriteMethod,
  url: string,
  body?: unknown,
): Promise<z.output<Schema>> {
  return schema.parse(await request(url, writeInit(method, body)));
}
