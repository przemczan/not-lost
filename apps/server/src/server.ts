import { migrate, openDatabase, type Database } from "@notlost/core";
import Fastify, { type FastifyInstance } from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { registerHealthRoute } from "./health-route.ts";
import { registerWebAndNotFound } from "./static-web.ts";

export interface ServerOptions {
  /** The SQLite file, or `:memory:`. */
  readonly databasePath: string;
  /** The folder with the built web app; the server serves no web app without it. */
  readonly webRoot?: string;
  /** pino options, or `false` for no logging. Logs go to stdout, where journald collects them. */
  readonly logger?: { readonly level: string } | false;
}

declare module "fastify" {
  interface FastifyInstance {
    readonly database: Database;
  }
}

/** Builds the server without listening, so tests use `inject()`: opens the database and applies its migrations. */
export async function buildServer(options: ServerOptions): Promise<FastifyInstance> {
  const database = openDatabase(options.databasePath);
  try {
    migrate(database);
    const app = Fastify({ logger: options.logger ?? false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    app.decorate("database", database);
    app.addHook("onClose", () => {
      database.sqlite.close();
    });
    registerHealthRoute(app);
    await registerWebAndNotFound(app, options.webRoot);
    return app;
  } catch (error) {
    database.sqlite.close();
    throw error;
  }
}
