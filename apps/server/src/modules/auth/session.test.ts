import {
  errorBodySchema,
  getSessionRoute,
  passwordNotSetBodySchema,
  signInPausedBodySchema,
  wrongPasswordBodySchema,
} from "@notlost/contracts";
import { sessions } from "@notlost/core";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fakeClock, PASSWORD, startTestServer, type TestServer } from "../../test-support.ts";
import { ABSOLUTE_TIMEOUT_MS, IDLE_TIMEOUT_MS } from "./sessions-service.ts";

const servers: TestServer[] = [];
const directories: string[] = [];

async function start(options: Parameters<typeof startTestServer>[0] = {}): Promise<TestServer> {
  const server = await startTestServer(options);
  servers.push(server);
  return server;
}

afterEach(async () => {
  for (const server of servers.splice(0)) await server.app.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const MINUTE = 60_000;

describe("signing in", () => {
  it("sets a session cookie that is HttpOnly, SameSite=Strict, for the whole site, without Max-Age or Secure over http", async () => {
    const server = await start();

    const response = await server.signIn();

    expect(response.statusCode).toBe(204);
    const cookie = String(response.headers["set-cookie"]);
    expect(cookie).toMatch(/^nl_session=[\w-]+; /);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Strict");
    expect(cookie).toContain("Path=/");
    expect(cookie).not.toMatch(/max-age|expires|secure/i);
    expect((await server.request({ method: "GET", url: "/api/session" })).json()).toMatchObject({ signedIn: true });
  });

  it("adds Secure when the request came over HTTPS", async () => {
    const server = await start({ trustProxy: true });

    const response = await server.request({
      method: "POST",
      url: "/api/session",
      payload: { password: PASSWORD },
      headers: { "x-forwarded-proto": "https" },
    });

    expect(String(response.headers["set-cookie"])).toContain("; Secure");
  });

  it("stores only the SHA-256 of the token", async () => {
    const server = await start();

    const response = await server.signIn();

    const token = String(response.headers["set-cookie"]).split(";")[0]?.split("=")[1] ?? "";
    const [row] = server.app.database.db.select().from(sessions).all();
    expect(row?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row?.tokenHash).not.toContain(token);
  });

  it("says how many tries are left after a wrong password", async () => {
    const server = await start();

    const response = await server.signIn("wrong");

    expect(response.statusCode).toBe(401);
    expect(wrongPasswordBodySchema.parse(response.json()).triesLeft).toBe(4);
    expect((await server.signIn("wrong")).json()).toMatchObject({ triesLeft: 3 });
  });

  it("resets the count after a success", async () => {
    const server = await start();
    await server.signIn("wrong");
    await server.signIn("wrong");
    await server.signIn();

    expect((await server.signIn("wrong")).json()).toMatchObject({ triesLeft: 4 });
  });

  it("answers 409 when no password is set", async () => {
    const server = await start({ withPassword: false });

    const response = await server.signIn("anything");

    expect(response.statusCode).toBe(409);
    passwordNotSetBodySchema.parse(response.json());
    expect((await server.request({ method: "GET", url: "/api/session" })).json()).toMatchObject({ passwordSet: false });
  });
});

async function failFive(server: TestServer): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt += 1) await server.signIn("wrong");
}

describe("GET /api/session", () => {
  it("gives the server's time zone, signed in or not", async () => {
    const server = await start({ timeZone: "Europe/Warsaw" });
    const state = getSessionRoute.response.parse((await server.request({ method: "GET", url: "/api/session" })).json());
    expect(state).toMatchObject({ signedIn: false, timeZone: "Europe/Warsaw" });
    await server.signIn();
    expect((await server.request({ method: "GET", url: "/api/session" })).json()).toMatchObject({
      signedIn: true,
      timeZone: "Europe/Warsaw",
    });
  });

  it("gives the host's time zone by default", async () => {
    const server = await start();
    const state = getSessionRoute.response.parse((await server.request({ method: "GET", url: "/api/session" })).json());
    expect(state.timeZone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });
});

describe("the sign-in pause", () => {
  it("starts after the fifth wrong password and refuses even the right one", async () => {
    const clock = fakeClock();
    const server = await start({ clock: clock.clock });
    await failFive(server);

    const response = await server.signIn();

    expect(response.statusCode).toBe(429);
    const body = signInPausedBodySchema.parse(response.json());
    expect(body.pausedUntil).toBe("2026-01-01T00:15:00.000Z");
    const state = getSessionRoute.response.parse((await server.request({ method: "GET", url: "/api/session" })).json());
    expect(state).toMatchObject({ signedIn: false, pausedUntil: body.pausedUntil });
  });

  it("does not count a refused attempt or extend the pause", async () => {
    const clock = fakeClock();
    const server = await start({ clock: clock.clock });
    await failFive(server);
    clock.advance(10 * MINUTE);
    await server.signIn("wrong");

    expect((await server.signIn()).json()).toMatchObject({ pausedUntil: "2026-01-01T00:15:00.000Z" });
  });

  it("ends after 15 minutes and the count starts again at 0", async () => {
    const clock = fakeClock();
    const server = await start({ clock: clock.clock });
    await failFive(server);
    clock.advance(15 * MINUTE);

    expect((await server.signIn("wrong")).json()).toMatchObject({ triesLeft: 4 });
    expect((await server.signIn()).statusCode).toBe(204);
  });

  it("survives a restart", async () => {
    const directory = mkdtempSync(join(tmpdir(), "notlost-server-"));
    directories.push(directory);
    const databasePath = join(directory, "notlost.db");
    const clock = fakeClock();
    const first = await start({ databasePath, clock: clock.clock });
    await failFive(first);
    await first.app.close();

    const second = await start({ databasePath, clock: clock.clock, withPassword: false });

    expect((await second.signIn()).statusCode).toBe(429);
  });

  it("checks passwords one at a time", async () => {
    const server = await start();

    const responses = await Promise.all(Array.from({ length: 7 }, () => server.signIn("wrong")));

    const codes = responses.map((response) => response.statusCode);
    expect(codes.filter((code) => code === 401)).toHaveLength(5);
    expect(codes.filter((code) => code === 429)).toHaveLength(2);
  });
});

describe("a session", () => {
  it("is ended by signing out, and signing out is allowed without a session", async () => {
    const server = await start();
    await server.signIn();

    const response = await server.request({ method: "DELETE", url: "/api/session" });

    expect(response.statusCode).toBe(204);
    expect(String(response.headers["set-cookie"])).toMatch(/^nl_session=;.*Max-Age=0/);
    expect(server.app.database.db.select().from(sessions).all()).toEqual([]);
    expect((await server.request({ method: "GET", url: "/api/audit" })).statusCode).toBe(401);
    expect((await server.request({ method: "DELETE", url: "/api/session" })).statusCode).toBe(204);
  });

  it("ends after 7 days without a request", async () => {
    const clock = fakeClock();
    const server = await start({ clock: clock.clock });
    await server.signIn();
    clock.advance(IDLE_TIMEOUT_MS - MINUTE);
    expect((await server.request({ method: "GET", url: "/api/notices/summary" })).statusCode).toBe(200);
    clock.advance(IDLE_TIMEOUT_MS - MINUTE);
    expect((await server.request({ method: "GET", url: "/api/notices/summary" })).statusCode).toBe(200);

    clock.advance(IDLE_TIMEOUT_MS);

    expect((await server.request({ method: "GET", url: "/api/notices/summary" })).statusCode).toBe(401);
    expect(server.app.database.db.select().from(sessions).all()).toEqual([]);
  });

  it("ends 30 days after sign-in however busy it is", async () => {
    const clock = fakeClock();
    const server = await start({ clock: clock.clock });
    await server.signIn();
    for (let elapsed = 0; elapsed < ABSOLUTE_TIMEOUT_MS - 5 * 24 * 60 * MINUTE; elapsed += 5 * 24 * 60 * MINUTE) {
      clock.advance(5 * 24 * 60 * MINUTE);
      expect((await server.request({ method: "GET", url: "/api/notices/summary" })).statusCode).toBe(200);
    }
    clock.advance(6 * 24 * 60 * MINUTE);

    expect((await server.request({ method: "GET", url: "/api/notices/summary" })).statusCode).toBe(401);
  });

  it("writes last_seen_at at most once a minute", async () => {
    const clock = fakeClock();
    const server = await start({ clock: clock.clock });
    await server.signIn();
    const lastSeen = (): string | undefined => server.app.database.db.select().from(sessions).get()?.lastSeenAt;
    const created = lastSeen();

    clock.advance(30_000);
    await server.request({ method: "GET", url: "/api/notices/summary" });
    expect(lastSeen()).toBe(created);

    clock.advance(30_000);
    await server.request({ method: "GET", url: "/api/notices/summary" });
    expect(lastSeen()).toBe("2026-01-01T00:01:00.000Z");
  });
});

describe("the guard", () => {
  it("answers 401 signed-out for everything but health and the session routes", async () => {
    const server = await start();

    for (const url of ["/api/audit", "/api/notices/summary", "/api/unknown"]) {
      const response = await server.request({ method: "GET", url });
      expect(response.statusCode, url).toBe(401);
      expect(errorBodySchema.parse(response.json()).code).toBe("signed-out");
    }
    expect((await server.request({ method: "GET", url: "/api/health" })).statusCode).toBe(200);
    expect((await server.request({ method: "GET", url: "/api/session" })).statusCode).toBe(200);
  });
});

describe("the CSRF check", () => {
  it("rejects a write from another origin", async () => {
    const server = await start();

    const response = await server.request({
      method: "POST",
      url: "/api/session",
      payload: { password: PASSWORD },
      headers: { origin: "http://evil.example" },
    });

    expect(response.statusCode).toBe(403);
    expect(errorBodySchema.parse(response.json()).code).toBe("forbidden-request");
  });

  it("rejects a write without the marker header, or with neither Origin nor same-origin fetch metadata", async () => {
    const server = await start();
    const post = (headers: Record<string, string | undefined>) =>
      server.app.inject({ method: "POST", url: "/api/session", payload: { password: PASSWORD }, headers });

    expect((await post({ host: "notlost.test", origin: "http://notlost.test" })).statusCode).toBe(403);
    expect((await post({ host: "notlost.test", "x-notlost-request": "1" })).statusCode).toBe(403);
    expect((await post({ host: "notlost.test", "x-notlost-request": "1", "sec-fetch-site": "cross-site" })).statusCode).toBe(403);
    expect((await post({ host: "notlost.test", "x-notlost-request": "1", "sec-fetch-site": "same-origin" })).statusCode).toBe(204);
  });

  it("rejects a body that is not JSON", async () => {
    const server = await start();

    for (const contentType of ["application/x-www-form-urlencoded", "text/plain"]) {
      const response = await server.request({
        method: "POST",
        url: "/api/session",
        payload: JSON.stringify({ password: PASSWORD }),
        headers: { "content-type": contentType },
      });

      expect(response.statusCode, contentType).toBe(415);
    }
  });
});
