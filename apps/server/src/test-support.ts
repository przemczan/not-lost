import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from "fastify";
import { IN_MEMORY } from "@notlost/core";
import type { Clock } from "./clock.ts";
import type { HelperClient } from "./helper/index.ts";
import type { DiskTimings } from "./modules/disks/index.ts";
import type { Timers } from "./modules/sync/runs/index.ts";
import { createPasswordHasher, createSessionsService, resetAdminPassword } from "./modules/auth/index.ts";
import { buildServer } from "./server.ts";

export const PASSWORD = "correct horse battery";
export const HOST = "notlost.test";

export interface FakeClock {
  readonly clock: Clock;
  advance(milliseconds: number): void;
}

export function fakeClock(start = "2026-01-01T00:00:00.000Z"): FakeClock {
  let now = new Date(start).getTime();
  return {
    clock: () => new Date(now),
    advance(milliseconds) {
      now += milliseconds;
    },
  };
}

const sameOriginHeaders = { host: HOST, origin: `http://${HOST}`, "x-notlost-request": "1" };

export interface TestServer {
  readonly app: FastifyInstance;
  /** A request as the web app sends it: same origin, with the marker header and the session cookie if signed in. */
  request(options: InjectOptions): Promise<LightMyRequestResponse>;
  /** The session cookie, once signed in. */
  cookie(): string | undefined;
  signIn(password?: string): Promise<LightMyRequestResponse>;
}

export interface TestServerOptions {
  readonly databasePath?: string;
  readonly clock?: Clock;
  readonly webRoot?: string;
  readonly trustProxy?: boolean;
  /** Set a password before starting; true unless `false`. */
  readonly withPassword?: boolean;
  /** The helper client: `createHelperClient` on a `startTestHelper` socket, or a fake. Default: no helper. */
  readonly helper?: HelperClient;
  /** Shortened disk timings, such as `{ presenceIntervalMs: 20, wakePollMs: 10 }`, for tests with real timers. */
  readonly diskTimings?: Partial<DiskTimings>;
  /** The disk event stream's heartbeat interval. */
  readonly diskEventsHeartbeatMs?: number;
  /** The run event streams' heartbeat interval. */
  readonly runEventsHeartbeatMs?: number;
  /** The IANA time zone schedules use. Default: the host's. */
  readonly timeZone?: string;
  /** The scheduler's timers. Default: the system's. */
  readonly timers?: Timers;
}

export async function startTestServer(options: TestServerOptions = {}): Promise<TestServer> {
  const clock = options.clock ?? fakeClock().clock;
  const app = await buildServer({
    databasePath: options.databasePath ?? IN_MEMORY,
    clock,
    trustProxy: options.trustProxy ?? false,
    ...(options.webRoot === undefined ? {} : { webRoot: options.webRoot }),
    ...(options.helper === undefined ? {} : { helper: options.helper }),
    ...(options.diskTimings === undefined ? {} : { diskTimings: options.diskTimings }),
    ...(options.diskEventsHeartbeatMs === undefined ? {} : { diskEventsHeartbeatMs: options.diskEventsHeartbeatMs }),
    ...(options.runEventsHeartbeatMs === undefined ? {} : { runEventsHeartbeatMs: options.runEventsHeartbeatMs }),
    ...(options.timeZone === undefined ? {} : { timeZone: options.timeZone }),
    ...(options.timers === undefined ? {} : { timers: options.timers }),
  });
  if (options.withPassword !== false) {
    await resetAdminPassword(app.database, createPasswordHasher(), createSessionsService(app.database, clock), PASSWORD, clock);
  }
  let cookie: string | undefined;
  const request = (inject: InjectOptions): Promise<LightMyRequestResponse> =>
    app.inject({
      ...inject,
      headers: { ...sameOriginHeaders, ...(cookie === undefined ? {} : { cookie }), ...inject.headers },
    });
  return {
    app,
    request,
    cookie: () => cookie,
    async signIn(password = PASSWORD) {
      const response = await request({ method: "POST", url: "/api/session", payload: { password } });
      const set = response.headers["set-cookie"];
      if (typeof set === "string") cookie = set.split(";")[0];
      return response;
    },
  };
}
