import { describe, expect, it } from "vitest";
import { errorBodySchema, healthRoute, healthSchema } from "./index.ts";

describe("health contract", () => {
  it("describes GET /api/health", () => {
    expect(healthRoute.method).toBe("GET");
    expect(healthRoute.path).toBe("/api/health");
  });

  it("accepts the ok status and nothing else", () => {
    expect(healthSchema.parse({ status: "ok" })).toEqual({ status: "ok" });
    expect(healthSchema.safeParse({ status: "down" }).success).toBe(false);
    expect(healthSchema.safeParse({ status: "ok", extra: 1 }).success).toBe(false);
  });
});

describe("error body", () => {
  it("needs a code and a message", () => {
    expect(errorBodySchema.parse({ code: "not-found", message: "Not found." })).toEqual({ code: "not-found", message: "Not found." });
    expect(errorBodySchema.safeParse({ code: "not-found" }).success).toBe(false);
  });
});
