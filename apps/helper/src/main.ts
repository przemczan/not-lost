import { chmodSync, mkdirSync } from "node:fs";
import { openDatabase } from "@notlost/core";
import { createRealHost } from "@notlost/host/real";
import pino from "pino";
import { loadHelperConfig, systemdActivatedFd } from "./config.ts";
import { userIdOf } from "./peer-user.ts";
import { startHelper } from "./server.ts";

async function main(): Promise<void> {
  const config = loadHelperConfig(process.env);
  const logger = pino({ level: config.logLevel });
  mkdirSync(config.mountRoot, { recursive: true, mode: 0o700 });
  chmodSync(config.mountRoot, 0o700);

  const peerUid = config.peerUser === undefined ? undefined : userIdOf(config.peerUser);
  const activatedFd = systemdActivatedFd(process.env, process.pid);
  const running = await startHelper({
    ports: createRealHost(),
    openDb: () => openDatabase(config.databasePath, { readonly: true }),
    keyPath: config.keyPath,
    listen:
      activatedFd === null
        ? { kind: "path", socketPath: config.socketPath, peerUid }
        : { kind: "fd", fd: activatedFd, socketPath: config.socketPath, peerUid },
    mountRoot: config.mountRoot,
    protectedPools: config.protectedPools,
    logger,
    version: process.env["npm_package_version"] ?? "0.0.0",
  });
  logger.info({ socketPath: running.socketPath ?? config.socketPath }, "The helper is listening.");

  const shutDown = (): void => {
    void running.close().then(() => process.exit(0));
  };
  process.once("SIGTERM", shutDown);
  process.once("SIGINT", shutDown);
}

main().catch((error: unknown) => {
  console.error("notlost-helper failed to start:", error instanceof Error ? error.message : error);
  process.exit(1);
});
