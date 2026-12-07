import { chmodSync, chownSync, fstatSync, lstatSync, statSync, unlinkSync, type Stats } from "node:fs";
import type { Server } from "node:net";
import { errorCode } from "../errno.ts";

export type ListenOptions =
  | {
      readonly kind: "path";
      readonly socketPath: string;
      /** The one user that may connect: the socket is owned by it. Needs root to chown. */
      readonly peerUid?: number | undefined;
      /** Test only: replaces the 0600 the helper sets, to check that a wrong mode is refused. */
      readonly socketModeForTests?: number;
    }
  | {
      /** A socket systemd opened for us (fd 3). */
      readonly kind: "fd";
      readonly fd: number;
      /**
       * The socket's path. `fstat` of a socket reports mode 0777 whatever the file's mode is, so the mode
       * and owner are read from the path; without it only "is a socket" can be checked.
       */
      readonly socketPath?: string;
      readonly peerUid?: number | undefined;
    };

const SOCKET_MODE = 0o600;
const GROUP_OR_OTHER_BITS = 0o077;

/** The reason the socket must not be served, or null when its mode and owner are as expected. */
export function socketProblem(stats: Stats, expectedOwners: readonly number[], checkMode: boolean): string | null {
  if (!stats.isSocket()) return "it is not a socket";
  if (checkMode && (stats.mode & GROUP_OR_OTHER_BITS) !== 0) {
    return `its mode ${(stats.mode & 0o7777).toString(8)} lets the group or others in`;
  }
  if (checkMode && !expectedOwners.includes(stats.uid)) return `it belongs to uid ${stats.uid}`;
  return null;
}

function ownersFor(peerUid: number | undefined): number[] {
  return peerUid === undefined ? [process.getuid?.() ?? 0, 0] : [peerUid];
}

function removeStaleSocket(path: string): void {
  let stats: Stats;
  try {
    stats = lstatSync(path);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return;
    throw error;
  }
  if (!stats.isSocket()) throw new Error(`${path} exists and is not a socket.`);
  unlinkSync(path);
}

function listening(server: Server, listen: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.once("listening", () => {
      server.off("error", reject);
      resolve();
    });
    listen();
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

/**
 * Starts listening and checks the socket before anything is served. Closes the listener and throws when the
 * socket is group- or world-accessible or has an unexpected owner. Returns the path to remove at shutdown.
 */
export async function listenSecurely(server: Server, listen: ListenOptions): Promise<string | null> {
  let created = false;
  try {
    if (listen.kind === "path") {
      removeStaleSocket(listen.socketPath);
      // Closes the window between bind and chmod in which the socket would follow the umask.
      const previousMask = process.umask(0o177);
      try {
        await listening(server, () => server.listen(listen.socketPath));
        created = true;
      } finally {
        process.umask(previousMask);
      }
      chmodSync(listen.socketPath, listen.socketModeForTests ?? SOCKET_MODE);
      if (listen.peerUid !== undefined) chownSync(listen.socketPath, listen.peerUid, -1);
      assertServable(statSync(listen.socketPath), listen.peerUid, true);
      return listen.socketPath;
    }
    await listening(server, () => server.listen({ fd: listen.fd }));
    if (listen.socketPath === undefined) assertServable(fstatSync(listen.fd), listen.peerUid, false);
    else assertServable(statSync(listen.socketPath), listen.peerUid, true);
    return null;
  } catch (error) {
    if (server.listening) await closeServer(server);
    if (created && listen.kind === "path") unlinkQuietly(listen.socketPath);
    throw error;
  }
}

function assertServable(stats: Stats, peerUid: number | undefined, checkMode: boolean): void {
  const problem = socketProblem(stats, ownersFor(peerUid), checkMode);
  if (problem !== null) throw new Error(`The helper refuses to serve: ${problem}.`);
}

export function unlinkQuietly(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Already gone.
  }
}
