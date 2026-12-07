import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorBodySchema, healthSchema } from "@notlost/contracts";
import { IN_MEMORY, schemaInfo } from "@notlost/core";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startTestServer, type TestServer } from "./test-support.ts";

let directory = "";
let started: TestServer | undefined;

async function start(options: { webRoot?: string; databasePath?: string } = {}): Promise<FastifyInstance> {
  started = await startTestServer({
    databasePath: options.databasePath ?? IN_MEMORY,
    ...(options.webRoot === undefined ? {} : { webRoot: options.webRoot }),
  });
  return started.app;
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "notlost-server-"));
  const webRoot = join(directory, "web");
  mkdirSync(join(webRoot, "assets"), { recursive: true });
  writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>NotLost</title>");
  writeFileSync(join(webRoot, "assets", "app-1a2b3c.js"), "console.log(1);");
});

afterEach(async () => {
  await started?.app.close();
  started = undefined;
  rmSync(directory, { recursive: true, force: true });
});

describe("GET /api/health", () => {
  it("answers a body that parses with the contract", async () => {
    const server = await start();

    const response = await server.inject({ method: "GET", url: "/api/health" });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toMatch(/^application\/json/);
    expect(healthSchema.parse(response.json())).toEqual({ status: "ok" });
  });
});

describe("unknown /api routes", () => {
  it("answer a JSON 404 with the shared error body, even with the web app served", async () => {
    const server = await start({ webRoot: join(directory, "web") });
    await started?.signIn();
    const cookie = String(started?.cookie());

    for (const url of ["/api/unknown", "/api", "/api/health/extra"]) {
      const response = await server.inject({ method: "GET", url, headers: { cookie } });
      expect(response.statusCode, url).toBe(404);
      expect(response.headers["content-type"]).toMatch(/^application\/json/);
      expect(errorBodySchema.parse(response.json()).code).toBe("not-found");
    }
  });

  it("answer a JSON 404 without a web app at all", async () => {
    const server = await start();

    const response = await server.inject({ method: "GET", url: "/anything" });

    expect(response.statusCode).toBe(404);
    expect(errorBodySchema.safeParse(response.json()).success).toBe(true);
  });
});

describe("the session guard", () => {
  it("answers unknown /api routes with 401 when signed out", async () => {
    const server = await start();

    const response = await server.inject({ method: "GET", url: "/api/unknown" });

    expect(response.statusCode).toBe(401);
    expect(errorBodySchema.parse(response.json()).code).toBe("signed-out");
  });

  it("leaves the web app public", async () => {
    const server = await start({ webRoot: join(directory, "web") });

    expect((await server.inject({ method: "GET", url: "/" })).statusCode).toBe(200);
  });
});

describe("the web app", () => {
  it("serves index.html at /", async () => {
    const server = await start({ webRoot: join(directory, "web") });

    const response = await server.inject({ method: "GET", url: "/" });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("<title>NotLost</title>");
  });

  it("serves hashed assets as immutable", async () => {
    const server = await start({ webRoot: join(directory, "web") });

    const response = await server.inject({ method: "GET", url: "/assets/app-1a2b3c.js" });

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toContain("immutable");
  });

  it("falls back to index.html for client routes", async () => {
    const server = await start({ webRoot: join(directory, "web") });

    const response = await server.inject({ method: "GET", url: "/disks/usb-1?tab=files" });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("<title>NotLost</title>");
  });

  it("keeps a missing asset a 404, and a POST outside /api a 404", async () => {
    const server = await start({ webRoot: join(directory, "web") });

    expect((await server.inject({ method: "GET", url: "/assets/gone.js" })).statusCode).toBe(404);
    expect((await server.inject({ method: "POST", url: "/somewhere" })).statusCode).toBe(404);
  });
});

describe("the database", () => {
  it("is opened in WAL mode and migrated on start", async () => {
    const server = await start({ databasePath: join(directory, "data", "notlost.db") });

    expect(server.database.sqlite.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(server.database.db.select().from(schemaInfo).all()).toEqual([]);
  });
});
