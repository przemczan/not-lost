import { healthSchema } from "@notlost/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, fetchJson, onSignedOut, sendJson } from "./fetch-json.ts";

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

describe("sendJson", () => {
  it("sends a write with the request header and a JSON body, and accepts a 204", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(sendJson("POST", "/api/session", { password: "secret" })).resolves.toBeUndefined();

    const init = fetchMock.mock.calls[0]?.[1];
    const headers = new Headers(init?.headers);
    expect(init?.method).toBe("POST");
    expect(headers.get("X-NotLost-Request")).toBe("1");
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(init?.body).toBe(JSON.stringify({ password: "secret" }));
  });

  it("declares no JSON body for a write without one, which the server would refuse", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);

    await sendJson("POST", "/api/disks/d1/wake");

    const init = fetchMock.mock.calls[0]?.[1];
    expect(new Headers(init?.headers).has("Content-Type")).toBe(false);
    expect(init?.body).toBeUndefined();
  });

  it("keeps the error body on the ApiError", async () => {
    stubFetch(Response.json({ code: "wrong-password", message: "Nope.", triesLeft: 3 }, { status: 401 }));

    const error = await sendJson("POST", "/api/session", { password: "x" }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ body: { code: "wrong-password", message: "Nope." }, payload: { triesLeft: 3 } });
  });

  it("calls the signed-out handler for a 401 signed-out, and only then", async () => {
    const handler = vi.fn<() => void>();
    const remove = onSignedOut(handler);

    stubFetch(Response.json({ code: "wrong-password", message: "Nope." }, { status: 401 }));
    await sendJson("POST", "/api/session", {}).catch(() => undefined);
    expect(handler).not.toHaveBeenCalled();

    stubFetch(Response.json({ code: "signed-out", message: "Sign in." }, { status: 401 }));
    await expect(fetchJson(healthSchema, "/api/health")).rejects.toBeInstanceOf(ApiError);
    expect(handler).toHaveBeenCalledTimes(1);
    remove();
  });
});
