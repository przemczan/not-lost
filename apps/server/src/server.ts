import { migrate, openDatabase, type Database } from "@notlost/core";
import Fastify, { type FastifyInstance } from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { systemClock, type Clock } from "./clock.ts";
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
import { NoticeRegistry, registerNoticesRoute } from "./modules/notices/notice-registry.ts";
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
}

/** What routes and later features use; `audit.record(...)` writes an audit entry. */
export interface Services {
  readonly audit: AuditLog;
  readonly notices: NoticeRegistry;
  readonly sessions: SessionsService;
  readonly signIn: SignInService;
}

declare module "fastify" {
  interface FastifyInstance {
    readonly database: Database;
    readonly services: Services;
  }
}

/** Builds the server without listening, so tests use `inject()`: opens the database and applies its migrations. */
export async function buildServer(options: ServerOptions): Promise<FastifyInstance> {
  const database = openDatabase(options.databasePath);
  try {
    migrate(database);
    const app = Fastify({ logger: options.logger ?? false, trustProxy: options.trustProxy ?? false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    // Bodies are JSON only (platform 0001): a cross-site form can send text/plain without a preflight.
    app.removeContentTypeParser("text/plain");
    app.decorate("database", database);
    app.addHook("onClose", () => {
      database.sqlite.close();
    });
    const clock = options.clock ?? systemClock;
    const sessions = createSessionsService(database, clock);
    const signIn = createSignInService(database, createPasswordHasher(), clock);
    const services: Services = { audit: new AuditLog(database, clock, app.log), notices: new NoticeRegistry(), sessions, signIn };
    app.decorate("services", services);
    registerApiGuard(app, sessions);
    registerHealthRoute(app);
    registerSessionRoutes(app, signIn, sessions);
    registerAuditRoute(app, services.audit);
    registerNoticesRoute(app, services.notices);
    await registerWebAndNotFound(app, options.webRoot);
    return app;
  } catch (error) {
    database.sqlite.close();
    throw error;
  }
}
