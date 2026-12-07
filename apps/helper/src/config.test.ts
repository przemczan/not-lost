import { describe, expect, it } from "vitest";
import { loadHelperConfig, systemdActivatedFd } from "./config.ts";

describe("loadHelperConfig", () => {
  it("has defaults", () => {
    expect(loadHelperConfig({})).toEqual({
      databasePath: "/var/lib/notlost/notlost.db",
      keyPath: "/etc/notlost/credentials/master.key",
      mountRoot: "/run/notlost/mnt",
      protectedPools: [],
      socketPath: "/run/notlost/helper.sock",
      peerUser: undefined,
      logLevel: "info",
    });
  });

  it("reads the environment", () => {
    const config = loadHelperConfig({
      NOTLOST_DATABASE_PATH: "/d.db",
      NOTLOST_KEY_PATH: "/k",
      NOTLOST_SMB_MOUNT_ROOT: "/m",
      NOTLOST_PROTECTED_POOLS: "rpool, bpool,,",
      NOTLOST_HELPER_SOCKET: "/s.sock",
      NOTLOST_HELPER_PEER_USER: "notlost",
      NOTLOST_LOG_LEVEL: "debug",
    });
    expect(config).toMatchObject({
      databasePath: "/d.db",
      keyPath: "/k",
      mountRoot: "/m",
      protectedPools: ["rpool", "bpool"],
      socketPath: "/s.sock",
      peerUser: "notlost",
      logLevel: "debug",
    });
  });

  it("refuses a peer user that is not a user name", () => {
    expect(() => loadHelperConfig({ NOTLOST_HELPER_PEER_USER: "997" })).toThrow(/must be a user name/);
    expect(() => loadHelperConfig({ NOTLOST_HELPER_PEER_USER: "not:lost" })).toThrow(/must be a user name/);
  });
});

describe("systemdActivatedFd", () => {
  it("uses fd 3 only for this process and one socket", () => {
    expect(systemdActivatedFd({ LISTEN_PID: "42", LISTEN_FDS: "1" }, 42)).toBe(3);
    expect(systemdActivatedFd({ LISTEN_PID: "41", LISTEN_FDS: "1" }, 42)).toBeNull();
    expect(systemdActivatedFd({ LISTEN_PID: "42", LISTEN_FDS: "2" }, 42)).toBeNull();
    expect(systemdActivatedFd({}, 42)).toBeNull();
  });
});
