import { existsSync } from "node:fs";
import { join } from "node:path";
import { createHelperClient } from "./helper/index.ts";
import { loadConfig } from "./config.ts";
import { notifyReady } from "./ready.ts";
import { buildServer } from "./server.ts";

const config = loadConfig(process.env);
const hasWebApp = existsSync(join(config.webRoot, "index.html"));

const app = await buildServer({
  databasePath: config.databasePath,
  ...(hasWebApp ? { webRoot: config.webRoot } : {}),
  logger: { level: config.logLevel },
  helper: createHelperClient({ socketPath: config.helperSocketPath }),
});
if (!hasWebApp) app.log.warn({ webRoot: config.webRoot }, "No built web app found; serving the API only");

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void app.close();
  });
}

try {
  await app.listen({ host: config.host, port: config.port });
  await notifyReady(process.env);
} catch (error) {
  app.log.error(error, "The server could not start");
  process.exit(1);
}
