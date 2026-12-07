import { fileURLToPath } from "node:url";

export interface Config {
  readonly host: string;
  readonly port: number;
  /** The SQLite file. */
  readonly databasePath: string;
  /** The folder with the built web app. */
  readonly webRoot: string;
  readonly logLevel: string;
  /** The root helper's Unix socket. */
  readonly helperSocketPath: string;
  /** The settings file the installed service reads; `backup --with-config` copies it. */
  readonly configFilePath: string;
}

export const defaultDatabasePath = "/var/lib/notlost/notlost.db";
export const defaultHelperSocketPath = "/run/notlost/helper.sock";
export const defaultConfigFilePath = "/etc/notlost/config.env";

/** `dist/web/`, next to `dist/main.js`, where the build copies the web app. */
const defaultWebRoot = fileURLToPath(new URL("./web/", import.meta.url));

/** Reads the settings from the environment; each has a default that suits the installed service. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const port = Number(env["NOTLOST_PORT"] ?? 8480);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`NOTLOST_PORT must be a port number, got "${env["NOTLOST_PORT"]}".`);
  }
  return {
    host: env["NOTLOST_HOST"] ?? "127.0.0.1",
    port,
    databasePath: env["NOTLOST_DATABASE_PATH"] ?? defaultDatabasePath,
    webRoot: env["NOTLOST_WEB_ROOT"] ?? defaultWebRoot,
    logLevel: env["NOTLOST_LOG_LEVEL"] ?? "info",
    helperSocketPath: env["NOTLOST_HELPER_SOCKET"] ?? defaultHelperSocketPath,
    configFilePath: env["NOTLOST_CONFIG_FILE"] ?? defaultConfigFilePath,
  };
}
