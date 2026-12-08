import { join } from "node:path";
import { openDatabase } from "@notlost/core";
import type { BlockUsageOptions } from "../blockUsage.ts";
import type { MountpointRoots } from "../guards/properties.ts";
import { startHelper, type RunningHelper } from "../server.ts";
import { createFakes, createTestHost, type HelperFakes, type TestHost } from "./context.ts";

export interface StartTestHelperOptions {
  /** An empty directory the test owns. Keep its path short: a Unix socket path holds about 100 characters. */
  readonly tmpDir: string;
  readonly fakes?: HelperFakes;
  readonly protectedPools?: readonly string[];
  readonly rootPool?: string | null;
  /** Where a mountpoint may be set, such as below the test's own folder. */
  readonly mountpointRoots?: MountpointRoots;
  /** Proc and sysfs trees the guards read block usage from, such as ones `writeBlockTree` made. */
  readonly blockUsage?: BlockUsageOptions;
  readonly withoutKey?: boolean;
}

export interface TestHelper {
  readonly socketPath: string;
  readonly fakes: HelperFakes;
  /** The temp database and key the helper reads: seed disks and shares here. */
  readonly host: TestHost;
  readonly helper: RunningHelper;
  close(): Promise<void>;
}

/** The real daemon on a temp socket with fake ports, a temp SQLite and a temp key file (root check off). */
export async function startTestHelper(options: StartTestHelperOptions): Promise<TestHelper> {
  const fakes = options.fakes ?? createFakes();
  const host = createTestHost({ ...options, fakes });
  const socketPath = join(options.tmpDir, "helper.sock");
  const helper = await startHelper({
    ports: fakes,
    openDb: () => openDatabase(host.databasePath, { readonly: true }),
    keyPath: host.keyPath,
    requireRootOwnedKey: false,
    listen: { kind: "path", socketPath },
    mountRoot: host.mountRoot,
    protectedPools: options.protectedPools ?? [],
    detectRootPool: async () => options.rootPool ?? null,
    ...(options.mountpointRoots === undefined ? {} : { mountpointRoots: options.mountpointRoots }),
    ...(options.blockUsage === undefined ? {} : { blockUsage: options.blockUsage }),
    logger: host.logger,
    version: "0.0.0-test",
  });
  return { socketPath, fakes, host, helper, close: () => helper.close() };
}
