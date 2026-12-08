import { mkdirSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { toHelperFailure } from "../failure.ts";
import { writeBlockTree, type BlockTreeSeed } from "./blockTree.ts";
import { createFakes, createTestHost, type TestHost } from "./context.ts";

export const TANK_GUID = "111";
export const START_MS = Date.parse("2026-12-08T10:00:00.000Z");

export interface DatasetHostOptions {
  /** The block tree, or a function of the mountpoints' root that answers it. */
  readonly tree?: Partial<BlockTreeSeed> | ((root: string) => Partial<BlockTreeSeed>);
  readonly protectedPools?: readonly string[];
}

export interface DatasetHost {
  readonly host: TestHost;
  /** Where the datasets' mountpoints are: `<root>/<dataset>`. It stands for `/`, where a pool's root dataset mounts. */
  readonly root: string;
  /** Stands for `/srv`, where a mountpoint may be set too. */
  readonly srv: string;
  /** Moves the confirmations' clock on. */
  advance(ms: number): void;
}

/**
 * A stored pool `tank` (GUID 111), imported, with `tank/data` (100 bytes), `tank/data/child` (50) and its snapshot
 * `s1` (5), the zvol `tank/data/vm` (25) and `tank/other`, each mountpoint under `root`, as the root dataset's own
 * mountpoint is `<root>/tank`; and a proc, sys and dev tree. A mountpoint may be set below `<root>/tank` or `srv`.
 */
export function createDatasetHost(directory: string, { tree = {}, protectedPools = [] }: DatasetHostOptions = {}): DatasetHost {
  // Its own directory each time, so a test may build several.
  const base = mkdtempSync(join(directory, "dataset-host-"));
  const root = join(base, "mounts");
  const srv = join(base, "srv");
  mkdirSync(root, { recursive: true });
  const fakes = createFakes();
  fakes.zfsHost.addPool({
    name: "tank",
    guid: TANK_GUID,
    imported: true,
    datasets: [
      { name: "", mountpoint: join(root, "tank") },
      { name: "data", usedBytes: 100 },
      { name: "data/child", usedBytes: 50 },
      { name: "data/vm", type: "zvol", usedBytes: 25 },
      { name: "other" },
    ],
  });
  fakes.zfsHost.addSnapshot({ dataset: "tank/data/child", name: "s1", usedBytes: 5 });
  const blockUsage = writeBlockTree(join(base, "host"), { disks: [], ...(typeof tree === "function" ? tree(root) : tree) });
  let now = START_MS;
  const tmpDir = join(base, "helper");
  mkdirSync(tmpDir);
  const host = createTestHost({
    tmpDir,
    fakes,
    blockUsage,
    protectedPools,
    mountpointRoots: { pools: root, others: [srv] },
    now: () => now,
  });
  host.seedDisk({ poolName: "tank", poolGuid: TANK_GUID });
  return { host, root, srv, advance: (ms) => (now += ms) };
}

/** `code/reason` of the refusal (`code` alone without a reason), or `none`. */
export async function refusalOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    const failure = toHelperFailure(error);
    return failure.reason === undefined ? failure.code : `${failure.code}/${failure.reason}`;
  }
  return "none";
}
