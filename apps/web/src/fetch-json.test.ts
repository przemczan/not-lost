import { healthSchema } from "@notlost/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, fetchJson } from "./fetch-json.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(response: Response): void {
  vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(response));
}

describe("fetchJson", () => {
  it("parses the answer with the schema", async () => {
    stubFetch(Response.json({ status: "ok" }));
    await expect(fetchJson(healthSchema, "/api/health")).resolves.toEqual({ status: "ok" });
  });

  it("throws an ApiError for a failed status", async () => {
    stubFetch(Response.json({ code: "not-found", message: "Not found." }, { status: 404 }));
    await expect(fetchJson(healthSchema, "/api/health")).rejects.toBeInstanceOf(ApiError);
  });

  it("throws when the body doesn't match the schema", async () => {
    stubFetch(Response.json({ status: "down" }));
    await expect(fetchJson(healthSchema, "/api/health")).rejects.toThrow(/status/);
  });
});
