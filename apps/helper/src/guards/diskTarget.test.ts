import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UsbDisk } from "@notlost/host";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { toHelperFailure } from "../failure.ts";
import { writeBlockTree, type BlockTreeSeed } from "../testing/blockTree.ts";
import { createFakes, createTestHost, type HelperFakes, type TestHost } from "../testing/context.ts";

const BUS_ID = "2-4";
const STORED = { vendor: "1111", product: "2222", serial: "S" };
const SDX: BlockTreeSeed["disks"][number] = {
  name: "sdx",
  majorMinor: "8:16",
  partitions: [
    { name: "sdx1", majorMinor: "8:17" },
    { name: "sdx2", majorMinor: "8:18" },
  ],
};

let directory: string;
let fakes: HelperFakes;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "notlost-helper-disk-target-"));
  fakes = createFakes();
  fakes.usb.addDevice({ busId: BUS_ID, ...STORED, bound: true, blockDevices: ["sdx"] });
  fakes.diskPreparation.addDisk({ name: "sdx" });
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

interface HostSetup {
  readonly tree?: Partial<BlockTreeSeed>;
  readonly protectedPools?: readonly string[];
  readonly rootPool?: string;
}

function hostWith({ tree = {}, protectedPools = [], rootPool }: HostSetup = {}): TestHost {
  const blockUsage = writeBlockTree(join(directory, "host"), { disks: [SDX], ...tree });
  return createTestHost({ tmpDir: directory, fakes, blockUsage, protectedPools, ...(rootPool === undefined ? {} : { rootPool }) });
}

async function listed(busId = BUS_ID): Promise<UsbDisk> {
  const device = (await fakes.usb.listDisks()).find((candidate) => candidate.busId === busId);
  if (device === undefined) throw new Error(`no ${busId}`);
  return device;
}

/** `code/reason` of the refusal, or `none`. */
async function refusalOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    const failure = toHelperFailure(error);
    return failure.reason === undefined ? failure.code : `${failure.code}/${failure.reason}`;
  }
  return "none";
}

describe("diskForWipe", () => {
  it("takes a USB disk that isn't a stored Disk and answers its one disk", async () => {
    const host = hostWith();
    await expect(host.context.diskTargets.diskForWipe(BUS_ID)).resolves.toMatchObject({ disk: "sdx", device: { busId: BUS_ID } });
  });

  it("can't name a disk that isn't behind a listed USB device", async () => {
    const host = hostWith({ tree: { disks: [SDX, { name: "sda", majorMinor: "8:0" }] } });
    expect(await refusalOf(host.context.diskTargets.diskForWipe("sda"))).toBe("NotFound");
    expect(await refusalOf(host.context.diskTargets.diskForWipe("/dev/sda"))).toBe("NotFound");
  });

  it("refuses an unbound USB device, which has no disk", async () => {
    fakes.usb.addDevice({ busId: "3-1", vendor: "a", product: "b" });
    expect(await refusalOf(hostWith().context.diskTargets.diskForWipe("3-1"))).toBe("NotFound");
  });

  it("refuses a stored Disk", async () => {
    const host = hostWith();
    host.seedDisk(STORED);
    expect(await refusalOf(host.context.diskTargets.diskForWipe(BUS_ID))).toBe("NotAllowed");
  });

  it("doesn't count a disk the helper bound since it started as stored", async () => {
    const host = hostWith();
    host.context.guard.noteBound(await listed());
    expect(host.context.diskTargets.isStoredDisk((await listed()).fingerprint)).toBe(false);
    expect(await refusalOf(host.context.diskTargets.diskForWipe(BUS_ID))).toBe("none");
  });
});

describe("the system-pool check", () => {
  it("refuses a disk holding the root pool, imported", async () => {
    fakes.zfsHost.addPool({ name: "rpool", imported: true, devices: ["sdx"] });
    expect(await refusalOf(hostWith({ rootPool: "rpool" }).context.diskTargets.diskForWipe(BUS_ID))).toBe("NotAllowed/target-system");
  });

  it("refuses a disk holding a protected pool, exported", async () => {
    fakes.zfsHost.addPool({ name: "vault", imported: false, devices: ["sdx"] });
    const host = hostWith({ protectedPools: ["vault"] });
    expect(await refusalOf(host.context.diskTargets.diskForWipe(BUS_ID))).toBe("NotAllowed/target-system");
  });

  it("runs before the stored-Disk, being-prepared and in-use checks", async () => {
    fakes.zfsHost.addPool({ name: "vault", imported: true, devices: ["sdx"] });
    const host = hostWith({
      protectedPools: ["vault"],
      tree: { mounts: [{ majorMinor: "8:17", mountPoint: "/srv", source: "/dev/sdx1" }] },
    });
    host.seedDisk(STORED);
    expect(await refusalOf(host.context.diskTargets.diskForWipe(BUS_ID))).toBe("NotAllowed/target-system");
    expect(await refusalOf(host.context.diskTargets.diskBeingPrepared(BUS_ID))).toBe("NotAllowed/target-system");
  });

  it("lets through a disk whose pool isn't a system pool", async () => {
    fakes.zfsHost.addPool({ name: "backup", imported: false, devices: ["sdx"] });
    expect(await refusalOf(hostWith({ protectedPools: ["vault"] }).context.diskTargets.diskForWipe(BUS_ID))).toBe("none");
  });
});

describe("the in-use checks", () => {
  it("refuses a disk with a partition mounted, found by major:minor whatever the source says", async () => {
    const host = hostWith({ tree: { mounts: [{ majorMinor: "8:18", mountPoint: "/media/x", source: "/dev/disk/by-uuid/abcd" }] } });
    expect(await refusalOf(host.context.diskTargets.diskForWipe(BUS_ID))).toBe("NotAllowed/target-in-use");
  });

  it("refuses a disk mounted whole", async () => {
    const host = hostWith({ tree: { mounts: [{ majorMinor: "8:16", mountPoint: "/media/x", source: "/dev/sdx" }] } });
    expect(await refusalOf(host.context.diskTargets.diskForWipe(BUS_ID))).toBe("NotAllowed/target-in-use");
  });

  it("refuses a disk with a partition in swap", async () => {
    const host = hostWith({ tree: { swaps: ["/dev/sdx2"] } });
    expect(await refusalOf(host.context.diskTargets.diskForWipe(BUS_ID))).toBe("NotAllowed/target-in-use");
  });

  it("refuses a disk with holders on a partition", async () => {
    const host = hostWith({ tree: { disks: [{ ...SDX, partitions: [{ name: "sdx1", majorMinor: "8:17", holders: ["dm-0"] }] }] } });
    expect(await refusalOf(host.context.diskTargets.diskForWipe(BUS_ID))).toBe("NotAllowed/target-in-use");
  });

  it("refuses a disk with holders on the disk itself", async () => {
    const host = hostWith({ tree: { disks: [{ ...SDX, holders: ["md0"] }] } });
    expect(await refusalOf(host.context.diskTargets.diskForWipe(BUS_ID))).toBe("NotAllowed/target-in-use");
  });

  it("refuses a disk holding a device of another imported pool", async () => {
    fakes.zfsHost.addPool({ name: "other", imported: true, devices: ["sdx"] });
    expect(await refusalOf(hostWith().context.diskTargets.diskForWipe(BUS_ID))).toBe("NotAllowed/target-in-use");
  });

  it("lets through a disk whose pool is exported, and one holding the pool the operation is about", async () => {
    fakes.zfsHost.addPool({ name: "old", imported: false, devices: ["sdx"] });
    const host = hostWith();
    expect(await refusalOf(host.context.diskTargets.diskForWipe(BUS_ID))).toBe("none");

    const guid = fakes.zfsHost.addPool({ name: "fresh", imported: true, devices: ["sdx"] });
    host.context.preparingDisks.markPrepared(await listed());
    expect(await refusalOf(host.context.diskTargets.diskBeingPrepared(BUS_ID))).toBe("NotAllowed/target-in-use");
    expect(await refusalOf(host.context.diskTargets.diskBeingPrepared(BUS_ID, { poolGuid: guid }))).toBe("none");
  });

  it("ignores mounts and swaps of other disks", async () => {
    const host = hostWith({
      tree: {
        disks: [SDX, { name: "sda", majorMinor: "8:0", partitions: [{ name: "sda1", majorMinor: "8:1", holders: ["dm-0"] }] }],
        mounts: [{ majorMinor: "8:1", mountPoint: "/", source: "/dev/sda1" }],
        swaps: ["/dev/sda2"],
      },
    });
    expect(await refusalOf(host.context.diskTargets.diskForWipe(BUS_ID))).toBe("none");
  });
});

describe("diskBeingPrepared", () => {
  it("refuses a disk that isn't being prepared", async () => {
    expect(await refusalOf(hostWith().context.diskTargets.diskBeingPrepared(BUS_ID))).toBe("NotAllowed");
  });

  it("takes a disk once markPrepared added it", async () => {
    const host = hostWith();
    host.context.preparingDisks.markPrepared(await listed());
    await expect(host.context.diskTargets.diskBeingPrepared(BUS_ID)).resolves.toMatchObject({ disk: "sdx" });
  });

  it("drops a disk once it is stored", async () => {
    const host = hostWith();
    host.context.preparingDisks.markPrepared(await listed());
    host.seedDisk(STORED);
    expect(await refusalOf(host.context.diskTargets.diskBeingPrepared(BUS_ID))).toBe("NotAllowed");
    expect(host.context.preparingDisks.has(await listed())).toBe(false);
  });

  it("drops a disk once usb.list no longer shows it, so plugging it in again doesn't bring it back", async () => {
    const host = hostWith();
    const device = await listed();
    host.context.preparingDisks.markPrepared(device);
    fakes.usb.removeDevice(BUS_ID);
    expect(await refusalOf(host.context.diskTargets.diskBeingPrepared(BUS_ID))).toBe("NotFound");
    fakes.usb.addDevice({ busId: BUS_ID, ...STORED, bound: true, blockDevices: ["sdx"] });
    expect(await refusalOf(host.context.diskTargets.diskBeingPrepared(BUS_ID))).toBe("NotAllowed");
  });

  it("forgets every disk when the helper restarts", async () => {
    hostWith().context.preparingDisks.markPrepared(await listed());
    expect(await refusalOf(hostWith().context.diskTargets.diskBeingPrepared(BUS_ID))).toBe("NotAllowed");
  });

  it("refuses a disk being prepared that is in use", async () => {
    const host = hostWith({ tree: { swaps: ["/dev/sdx1"] } });
    host.context.preparingDisks.markPrepared(await listed());
    expect(await refusalOf(host.context.diskTargets.diskBeingPrepared(BUS_ID))).toBe("NotAllowed/target-in-use");
  });

  it("refuses a disk with a signature the preparation didn't write", async () => {
    fakes.diskPreparation.addDisk({ name: "sdx", partitions: [{ sizeBytes: 1024 * 1024 * 1024, fileSystem: "ext4" }] });
    const host = hostWith();
    host.context.preparingDisks.markPrepared(await listed());
    expect(await refusalOf(host.context.diskTargets.diskBeingPrepared(BUS_ID))).toBe("NotAllowed/target-in-use");
  });

  it("lets through the signatures the preparation noted as its own", async () => {
    const host = hostWith();
    const device = await listed();
    host.context.preparingDisks.markPrepared(device);
    await fakes.diskPreparation.writePartitionTable("sdx", [{ sizeBytes: "rest", typeGuid: fakes.fileSystem.partitionType }]);
    expect(await refusalOf(host.context.diskTargets.diskBeingPrepared(BUS_ID))).toBe("NotAllowed/target-in-use");
    host.context.preparingDisks.noteWritten(device, await fakes.diskPreparation.readLayout("sdx"));
    expect(await refusalOf(host.context.diskTargets.diskBeingPrepared(BUS_ID))).toBe("none");
  });
});

describe("diskForRead", () => {
  it("reads a stored Disk and a disk being prepared, but no system pool's disk", async () => {
    const host = hostWith();
    host.seedDisk(STORED);
    expect(await refusalOf(host.context.diskTargets.diskForRead(BUS_ID))).toBe("none");
    fakes.zfsHost.addPool({ name: "vault", imported: false, devices: ["sdx"] });
    expect(await refusalOf(hostWith({ protectedPools: ["vault"] }).context.diskTargets.diskForRead(BUS_ID))).toBe(
      "NotAllowed/target-system",
    );
  });

  it("reads a stored Disk whose Pool is imported", async () => {
    fakes.zfsHost.addPool({ name: "media", imported: true, devices: ["sdx"] });
    const host = hostWith();
    host.seedDisk(STORED);
    expect(await refusalOf(host.context.diskTargets.diskForRead(BUS_ID))).toBe("none");
  });

  it("reads a stored Disk with a partition mounted, in swap or held", async () => {
    const trees: Partial<BlockTreeSeed>[] = [
      { mounts: [{ majorMinor: "8:17", mountPoint: "/media/x", source: "/dev/sdx1" }] },
      { swaps: ["/dev/sdx2"] },
      { disks: [{ ...SDX, partitions: [{ name: "sdx1", majorMinor: "8:17", holders: ["dm-0"] }] }] },
    ];
    hostWith().seedDisk(STORED);
    for (const tree of trees) {
      const host = hostWith({ tree });
      expect(await refusalOf(host.context.diskTargets.diskForRead(BUS_ID))).toBe("none");
    }
  });

  it("still refuses a stored Disk in a system pool, imported", async () => {
    fakes.zfsHost.addPool({ name: "rpool", imported: true, devices: ["sdx"] });
    const host = hostWith({ rootPool: "rpool" });
    host.seedDisk(STORED);
    expect(await refusalOf(host.context.diskTargets.diskForRead(BUS_ID))).toBe("NotAllowed/target-system");
  });

  it("refuses a disk in use, and one holding an imported pool its preparation didn't create", async () => {
    expect(await refusalOf(hostWith({ tree: { swaps: ["/dev/sdx1"] } }).context.diskTargets.diskForRead(BUS_ID))).toBe(
      "NotAllowed/target-in-use",
    );
    const guid = fakes.zfsHost.addPool({ name: "fresh", imported: true, devices: ["sdx"] });
    const host = hostWith();
    expect(await refusalOf(host.context.diskTargets.diskForRead(BUS_ID))).toBe("NotAllowed/target-in-use");
    host.context.preparingDisks.markPrepared(await listed());
    host.context.preparingDisks.noteCreated(await listed(), { name: "fresh", guid });
    expect(await refusalOf(host.context.diskTargets.diskForRead(BUS_ID))).toBe("none");
    expect(await refusalOf(host.context.diskTargets.diskBeingPrepared(BUS_ID))).toBe("none");
    host.context.preparingDisks.forgetPool(guid);
    expect(await refusalOf(host.context.diskTargets.diskBeingPrepared(BUS_ID))).toBe("NotAllowed/target-in-use");
  });

  it("forgets the created pools when the disk is wiped again", async () => {
    const guid = fakes.zfsHost.addPool({ name: "fresh", imported: true, devices: ["sdx"] });
    const host = hostWith();
    host.context.preparingDisks.markPrepared(await listed());
    host.context.preparingDisks.noteCreated(await listed(), { name: "fresh", guid });
    host.context.preparingDisks.markPrepared(await listed());
    expect(host.context.preparingDisks.createdPools(await listed())).toEqual([]);
    expect(await refusalOf(host.context.diskTargets.diskForWipe(BUS_ID))).toBe("NotAllowed/target-in-use");
  });
});
