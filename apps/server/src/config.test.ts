import { describe, expect, it } from "vitest";
import { defaultDatabasePath, loadConfig } from "./config.ts";

describe("loadConfig", () => {
  it("defaults the database to /var/lib/notlost/notlost.db", () => {
    const config = loadConfig({});
    expect(config.databasePath).toBe(defaultDatabasePath);
    expect(config.databasePath).toBe("/var/lib/notlost/notlost.db");
    expect(config.port).toBe(8480);
    expect(config.helperSocketPath).toBe("/run/notlost/helper.sock");
    expect(config.configFilePath).toBe("/etc/notlost/config.env");
  });

  it("reads the environment", () => {
    const config = loadConfig({
      NOTLOST_DATABASE_PATH: "/tmp/x.db",
      NOTLOST_PORT: "9000",
      NOTLOST_HOST: "0.0.0.0",
      NOTLOST_HELPER_SOCKET: "/tmp/h.sock",
      NOTLOST_CONFIG_FILE: "/tmp/config.env",
    });
    expect(config).toMatchObject({
      databasePath: "/tmp/x.db",
      port: 9000,
      host: "0.0.0.0",
      helperSocketPath: "/tmp/h.sock",
      configFilePath: "/tmp/config.env",
    });
  });

  it("refuses a port that is not a port number", () => {
    expect(() => loadConfig({ NOTLOST_PORT: "http" })).toThrow(/NOTLOST_PORT/);
  });
});
