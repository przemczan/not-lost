export interface HelperConfig {
  readonly databasePath: string;
  readonly keyPath: string;
  readonly mountRoot: string;
  readonly protectedPools: string[];
  readonly socketPath: string;
  /** The one user that may connect, by name: the socket's owner. */
  readonly peerUser: string | undefined;
  readonly logLevel: string;
}

const USER_NAME = /^[a-z_][a-z0-9_-]*$/;

export function loadHelperConfig(env: Readonly<Record<string, string | undefined>>): HelperConfig {
  const text = (name: string, fallback: string): string => {
    const value = env[name];
    return value === undefined || value === "" ? fallback : value;
  };
  const peerUserText = env["NOTLOST_HELPER_PEER_USER"];
  const peerUser = peerUserText === undefined || peerUserText === "" ? undefined : peerUserText;
  if (peerUser !== undefined && !USER_NAME.test(peerUser)) {
    throw new Error("NOTLOST_HELPER_PEER_USER must be a user name.");
  }
  return {
    databasePath: text("NOTLOST_DATABASE_PATH", "/var/lib/notlost/notlost.db"),
    keyPath: text("NOTLOST_KEY_PATH", "/etc/notlost/credentials/master.key"),
    mountRoot: text("NOTLOST_SMB_MOUNT_ROOT", "/run/notlost/mnt"),
    protectedPools: text("NOTLOST_PROTECTED_POOLS", "")
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name !== ""),
    socketPath: text("NOTLOST_HELPER_SOCKET", "/run/notlost/helper.sock"),
    peerUser,
    logLevel: text("NOTLOST_LOG_LEVEL", "info"),
  };
}

const SYSTEMD_FIRST_FD = 3;

/** The socket systemd passes (fd 3) when it is meant for this process, else null. */
export function systemdActivatedFd(env: Readonly<Record<string, string | undefined>>, pid: number): number | null {
  return env["LISTEN_PID"] === String(pid) && env["LISTEN_FDS"] === "1" ? SYSTEMD_FIRST_FD : null;
}
