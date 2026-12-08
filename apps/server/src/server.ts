import { openDatabase, type Database } from "@notlost/core";
import Fastify, { type FastifyInstance } from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { systemClock, type Clock } from "./clock.ts";
import { createUnavailableHelperClient, type HelperClient } from "./helper/index.ts";
import { migrateWithBackup } from "./migrations.ts";
import { registerHealthRoute } from "./health-route.ts";
import { AuditLog } from "./modules/audit/audit-log.ts";
import { registerAuditRoute } from "./modules/audit/audit-route.ts";
import {
  createPasswordHasher,
  createSessionsService,
  createSignInService,
  registerApiGuard,
  registerSessionRoutes,
  type SessionsService,
  type SignInService,
} from "./modules/auth/index.ts";
import { createConfirmationService, registerConfirmationRoutes, type ConfirmationService } from "./modules/confirmations/index.ts";
import { createDatasetService, registerDatasetRoutes, type DatasetService } from "./modules/datasets/index.ts";
import { createBrowseService, registerBrowseRoutes, type BrowseService } from "./modules/browse/index.ts";
import { registerDiskRoutes } from "./modules/disks/routes.ts";
import { createDiskDevices, type DiskDevices, type DiskTimings } from "./modules/disks/index.ts";
import { NoticeRegistry, registerNoticesRoute } from "./modules/notices/notice-registry.ts";
import { createSnapshotService, registerSnapshotRoutes, type SnapshotService } from "./modules/snapshots/index.ts";
import {
  createScheduleService,
  createSyncService,
  hostTimeZone,
  registerScheduleRoutes,
  registerSyncRoutes,
  startScheduler,
  type Scheduler,
  type ScheduleService,
  type SyncService,
} from "./modules/sync/index.ts";
import type { Timers } from "./modules/sync/runs/index.ts";
import { createZvolService, registerZvolRoutes, type ZvolService } from "./modules/zvols/index.ts";
import { registerWebAndNotFound } from "./static-web.ts";

export interface ServerOptions {
  /** The SQLite file, or `:memory:`. */
  readonly databasePath: string;
  /** The folder with the built web app; the server serves no web app without it. */
  readonly webRoot?: string;
  /** pino options, or `false` for no logging. Logs go to stdout, where journald collects them. */
  readonly logger?: { readonly level: string } | false;
  /** The time the server works with; tests pass a fake. */
  readonly clock?: Clock;
  /** Fastify's `trustProxy`: set it behind a TLS-terminating proxy, so `request.protocol` follows `X-Forwarded-Proto`. */
  readonly trustProxy?: boolean | string;
  /** The root helper's client. Without it every helper call fails as unavailable. */
  readonly helper?: HelperClient;
  /** Shortens the disk timings (presence poll, wake limit, leases); tests use it. */
  readonly diskTimings?: Partial<DiskTimings>;
  /** The disk event stream's heartbeat interval; tests shorten it. */
  readonly diskEventsHeartbeatMs?: number;
  /** The run event streams' heartbeat interval; tests shorten it. */
  readonly runEventsHeartbeatMs?: number;
  /** The IANA time zone schedules use. Default: the host's, read here once, so a change applies at the next start. */
  readonly timeZone?: string;
  /** The timers of the scheduler and of Browse; tests pass their own. */
  readonly timers?: Timers;
}

/** What routes and later features use; `audit.record(...)` writes an audit entry. */
export interface Services {
  readonly audit: AuditLog;
  readonly browse: BrowseService;
  readonly confirmations: ConfirmationService;
  readonly datasets: DatasetService;
  readonly zvols: ZvolService;
  readonly disks: DiskDevices;
  readonly notices: NoticeRegistry;
  readonly schedules: ScheduleService;
  /** Started after `sync.ready`; tests call its `tick`. */
  readonly scheduler: Scheduler;
  readonly sessions: SessionsService;
  readonly signIn: SignInService;
  readonly snapshots: SnapshotService;
  readonly sync: SyncService;
}

declare module "fastify" {
  interface FastifyInstance {
    readonly database: Database;
    readonly services: Services;
  }
}

/** Builds the server without listening, so tests use `inject()`: opens the database and applies its migrations. */
export async function buildServer(options: ServerOptions): Promise<FastifyInstance> {
  const clock = options.clock ?? systemClock;
  const timeZone = options.timeZone ?? hostTimeZone();
  const database = openDatabase(options.databasePath);
  try {
    migrateWithBackup(database, options.databasePath, clock);
    const app = Fastify({ logger: options.logger ?? false, trustProxy: options.trustProxy ?? false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    // Bodies are JSON only (platform 0001): a cross-site form can send text/plain without a preflight.
    app.removeContentTypeParser("text/plain");
    app.decorate("database", database);
    app.addHook("onClose", () => {
      database.sqlite.close();
    });
    const sessions = createSessionsService(database, clock);
    const signIn = createSignInService(database, createPasswordHasher(), clock);
    const audit = new AuditLog(database, clock, app.log);
    const helper = options.helper ?? createUnavailableHelperClient();
    const disks = createDiskDevices({
      database,
      helper,
      audit,
      clock,
      ...(options.diskTimings === undefined ? {} : { timings: options.diskTimings }),
    });
    // Registered after the database's hook: Fastify runs onClose hooks last-in first-out, so the poll stops first.
    app.addHook("onClose", () => {
      disks.close();
    });
    const notices = new NoticeRegistry();
    const schedules = createScheduleService({ database, clock, timeZone });
    const sync = createSyncService({ database, helper, disks, audit, notices, clock, schedules, logger: app.log });
    // After the disks' hook, so it runs before it: workers stop and hooks abort while the disks still answer.
    app.addHook("onClose", () => sync.close());
    // Registers the after-run snapshot and prune on the run engine.
    const snapshots = createSnapshotService({ database, helper, disks, audit, clock, runs: sync.runs });
    // Reports the snapshots open in Browse to the snapshots service, so they are not removed meanwhile.
    const browse = createBrowseService({ helper, disks, snapshots, ...(options.timers === undefined ? {} : { timers: options.timers }) });
    // After the disks' hook, so it runs before it: open downloads abort while the leases still exist.
    app.addHook("onClose", () => {
      browse.close();
    });
    const datasets = createDatasetService({ database, helper, disks, audit, clock });
    const zvols = createZvolService({ database, helper, disks, audit });
    const confirmations = createConfirmationService({ database, helper, disks });
    const scheduler = startScheduler({
      sync,
      jobs: sync.jobs,
      schedules,
      clock,
      log: app.log,
      ...(options.timers === undefined ? {} : { timers: options.timers }),
    });
    // After the sync's hook, so it runs before it: no scheduled run starts while the workers stop.
    app.addHook("onClose", () => scheduler.stop());
    const services: Services = {
      audit,
      browse,
      confirmations,
      datasets,
      disks,
      notices,
      schedules,
      scheduler,
      sessions,
      signIn,
      snapshots,
      sync,
      zvols,
    };
    app.decorate("services", services);
    registerApiGuard(app, sessions);
    registerHealthRoute(app);
    registerSessionRoutes(app, signIn, sessions, timeZone);
    registerScheduleRoutes(app, schedules);
    registerAuditRoute(app, services.audit);
    registerNoticesRoute(app, services.notices);
    registerDiskRoutes(
      app,
      services.disks,
      options.diskEventsHeartbeatMs === undefined ? {} : { heartbeatMs: options.diskEventsHeartbeatMs },
    );
    registerSyncRoutes(app, services.sync, {
      diskExists: (diskId) => services.disks.get(diskId) !== null,
      ...(options.runEventsHeartbeatMs === undefined ? {} : { heartbeatMs: options.runEventsHeartbeatMs }),
    });
    registerSnapshotRoutes(app, services.snapshots);
    registerBrowseRoutes(app, services.browse);
    registerDatasetRoutes(app, services.datasets);
    registerZvolRoutes(app, services.zvols);
    registerConfirmationRoutes(app, services.confirmations);
    await registerWebAndNotFound(app, options.webRoot);
    return app;
  } catch (error) {
    database.sqlite.close();
    throw error;
  }
}
