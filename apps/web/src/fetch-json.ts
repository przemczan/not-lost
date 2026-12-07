import type { z } from "zod";

/** A request that came back with a status outside 200–299. */
export class ApiError extends Error {
  override readonly name = "ApiError";
  readonly status: number;

  constructor(status: number) {
    super(`The server answered ${status}.`);
    this.status = status;
  }
}

/** GETs `url` and parses the JSON answer with `schema`, so a body that doesn't match the contract is an error. */
export async function fetchJson<Schema extends z.ZodType>(schema: Schema, url: string): Promise<z.output<Schema>> {
  const response = await fetch(url, { credentials: "same-origin", headers: { Accept: "application/json" } });
  if (!response.ok) throw new ApiError(response.status);
  return schema.parse(await response.json());
}
