import { spawnSync } from "node:child_process";
import { appendFile, mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RsyncHarness } from "../../src/contract/rsync.contract.ts";
import type { SmartHarness } from "../../src/contract/smart.contract.ts";
import type { SmbHarness } from "../../src/contract/smb.contract.ts";
import type { UsbHarness } from "../../src/contract/usb.contract.ts";
import type { ZfsHarness } from "../../src/contract/zfs.contract.ts";
import type { FileSystemHarness } from "../../src/contract/fileSystem.contract.ts";
import type { DiskPreparationHarness } from "../../src/contract/diskPreparation.contract.ts";
import { FakeRsyncPort } from "../../src/fakes/rsync.ts";
import { FakeSmartPort } from "../../src/fakes/smart.ts";
import { FakeSmbPort } from "../../src/fakes/smb.ts";
import { FakeUsbPort } from "../../src/fakes/usb.ts";
import { FakeZfsHost } from "../../src/fakes/zfsHost.ts";
import { FakeDiskPreparation, fakeWholeDiskRef, type FakePartitionSeed } from "../../src/fakes/diskPreparation.ts";
import { MIB } from "../../src/ports/diskPreparation.ts";
import { RealDiskPreparationPort } from "../../src/real/diskPreparation.ts";
import { RealRsyncPort } from "../../src/real/rsync.ts";
import { RealSmartPort } from "../../src/real/smart.ts";
import { RealSmbPort } from "../../src/real/smb.ts";
import { RealUsbPort } from "../../src/real/usb.ts";
import { createCommandRunner, type CommandResult } from "../../src/real/runner.ts";
import { readFixture } from "./fixture.ts";
import { DiskSimulator, type SimulatedPartitionSeed } from "./diskSimulator.ts";
import { RecordingRunner } from "./recordingRunner.ts";

export const hasRsync = spawnSync("rsync", ["--version"], { stdio: "ignore" }).status === 0;

const makeTempDirectory = () => mkdtemp(path.join(tmpdir(), "notlost-host-"));

export async function fakeUsbHarness(): Promise<UsbHarness> {
  const port = new FakeUsbPort();
  return { port, canChangeState: true, addDevice: (device) => Promise.resolve(port.addDevice(device)), cleanup: () => Promise.resolve() };
}

/**
 * A sysfs tree in a temporary directory. Writes to its `bind` and `unbind` files change nothing, so state cannot change,
 * and commands such as `hdparm` are recorded, never run.
 */
export async function sysfsUsbHarness(): Promise<UsbHarness & { readonly sysfsRoot: string }> {
  const sysfsRoot = await makeTempDirectory();
  const devices = path.join(sysfsRoot, "bus/usb/devices");
  const driver = path.join(sysfsRoot, "bus/usb/drivers/usb");
  await mkdir(devices, { recursive: true });
  await mkdir(driver, { recursive: true });
  return {
    sysfsRoot,
    port: new RealUsbPort({ runner: new RecordingRunner(), sysfsRoot }),
    canChangeState: false,
    async addDevice({ busId, vendor, product, serial, bound, blockDevices = [], model = "Disk", sizeBytes = 0 }) {
      await mkdir(path.join(devices, busId));
      await writeFile(path.join(devices, busId, "idVendor"), `${vendor}\n`);
      await writeFile(path.join(devices, busId, "idProduct"), `${product}\n`);
      if (serial !== undefined) await writeFile(path.join(devices, busId, "serial"), `${serial}\n`);
      if (bound) await writeFile(path.join(driver, busId), "");
      for (const [index, name] of blockDevices.entries()) {
        await mkdir(path.join(devices, busId, `${busId}:1.0/host6/target6:0:0/6:0:0:${index}/block`, name), { recursive: true });
        if (index > 0) continue;
        await mkdir(path.join(sysfsRoot, "block", name, "device"), { recursive: true });
        await writeFile(path.join(sysfsRoot, "block", name, "device/model"), `${model}   \n`);
        await writeFile(path.join(sysfsRoot, "block", name, "size"), `${sizeBytes / 512}\n`);
      }
    },
    cleanup: () => rm(sysfsRoot, { recursive: true, force: true }),
  };
}

export async function fakeSmartHarness(): Promise<SmartHarness> {
  const port = new FakeSmartPort();
  return {
    port,
    addHealthyDisk: (blockDevice) => Promise.resolve(port.setReport(blockDevice)),
    addDiskWithoutPassThrough: (blockDevice) =>
      Promise.resolve(port.setReading(blockDevice, { kind: "unavailable", reason: "This USB adapter doesn't pass SMART data through." })),
    cleanup: () => Promise.resolve(),
  };
}

const smartctlReply = (name: string, exitCode: number) => ({ exitCode, stdout: readFixture(`smartctl/${name}`) });

/** The real adapter on a runner that answers each smartctl run from the recorded fixtures of the disk it names. */
export async function recordedSmartHarness(): Promise<SmartHarness> {
  const disks = new Map<string, (argv: readonly string[]) => Partial<CommandResult>>();
  const runner = new RecordingRunner().replyAlways((argv) => disks.get(argv.at(-1) ?? "")?.(argv) ?? { exitCode: 2 });
  return {
    port: new RealSmartPort({ runner }),
    addHealthyDisk: (blockDevice) => Promise.resolve(void disks.set(`/dev/${blockDevice}`, () => smartctlReply("sat-healthy.txt", 0))),
    addDiskWithoutPassThrough: (blockDevice) =>
      Promise.resolve(
        void disks.set(`/dev/${blockDevice}`, (argv) =>
          argv.includes("sat") ? smartctlReply("sat-no-pass-through.txt", 2) : smartctlReply("auto-unknown-bridge.txt", 1),
        ),
      ),
    cleanup: () => Promise.resolve(),
  };
}

export async function fakeSmbHarness(): Promise<SmbHarness> {
  const port = new FakeSmbPort();
  return {
    port,
    canMount: true,
    addShare: (share) => port.addShare(share),
    seedMount: (mountPoint) => Promise.resolve(port.seedMount(mountPoint)),
    cleanup: () => Promise.resolve(),
  };
}

/** A mountinfo file in a temporary directory, read by the real adapter. Nothing can be mounted. */
export async function mountInfoSmbHarness(): Promise<SmbHarness> {
  const directory = await makeTempDirectory();
  const mountInfoPath = path.join(directory, "mountinfo");
  await writeFile(mountInfoPath, "22 1 253:0 / / rw,relatime shared:1 - ext4 /dev/mapper/vg-root rw\n");
  let id = 100;
  return {
    port: new RealSmbPort({ runner: createCommandRunner(), mountInfoPath }),
    canMount: false,
    addShare: () => undefined,
    seedMount: (mountPoint) => {
      const escaped = mountPoint.replaceAll("\\", "\\134").replaceAll(" ", "\\040").replaceAll("\t", "\\011").replaceAll("\n", "\\012");
      return appendFile(mountInfoPath, `${id++} 22 0:40 / ${escaped} rw,relatime shared:50 - cifs //nas/share rw\n`);
    },
    cleanup: () => rm(directory, { recursive: true, force: true }),
  };
}

const LINUX_DATA_TYPE = "0FC63DAF-8483-4772-8E79-3D69D8477DE4";

/**
 * Pools seeded on one `FakeZfsHost`, each with the datasets the ZFS and file-system contracts expect, on one Partition
 * of a disk of its own.
 */
function seedPools(host: FakeZfsHost) {
  let counter = 0;
  return (heldElsewhere: boolean) => {
    const index = ++counter;
    const name = `pool${index}`;
    const datasets = [{ name: "data" }, { name: "data/child" }, { name: "other" }, { name: "vol", type: "zvol" as const }];
    const members = [
      {
        vdevGuid: String(9000 + index),
        disk: `pooldisk${index}`,
        partitionUuid: `3f2a5c1e-9b7d-4e0a-8c6f-${String(index).padStart(12, "0")}`,
        partitionNumber: 1,
        wholeDisk: false,
      },
    ];
    return { name, guid: host.addPool({ name, heldElsewhere, datasets, members }) };
  };
}

export async function fakeFileSystemHarness(): Promise<FileSystemHarness> {
  const devices = new FakeDiskPreparation();
  const host = new FakeZfsHost({ devices });
  const createPool = seedPools(host);
  let mirrors = 0;
  let blanks = 0;
  const nextDisk = diskNames();
  return {
    port: host.fileSystem,
    listsMembers: true,
    createExportedPool: () => Promise.resolve(createPool(false)),
    createExportedMirrorPool: () => {
      const name = `mirror${++mirrors}`;
      const members = ["a", "b"].map((side, index) => ({
        vdevGuid: String(8000 + mirrors * 2 + index),
        disk: `mirror${mirrors}${side}`,
        partitionUuid: null,
        partitionNumber: null,
        wholeDisk: true,
      }));
      return Promise.resolve({ name, guid: host.addPool({ name, members }) });
    },
    /** A mirror seeded with its first side's disk present and the second side's vdev GUID absent. */
    createExportedMirrorPoolMissingSide: () => {
      const name = `mirror${++mirrors}`;
      const present = {
        vdevGuid: String(8000 + mirrors * 2),
        disk: `mirror${mirrors}a`,
        partitionUuid: null,
        partitionNumber: null,
        wholeDisk: true,
      };
      const absentVdevGuid = String(8000 + mirrors * 2 + 1);
      return Promise.resolve({ name, guid: host.addPool({ name, members: [present], absentMembers: [absentVdevGuid] }), absentVdevGuid });
    },
    createPoolHeldElsewhere: () => Promise.resolve(createPool(true)),
    createSnapshot: (dataset, name) => Promise.resolve(host.addSnapshot({ dataset, name })),
    createClone: (snapshot, cloneName) => {
      const [pool = "", ...rest] = cloneName.split("/");
      host.addDataset(pool, { name: rest.join("/") });
      return Promise.resolve(host.addClone(snapshot, cloneName));
    },
    labelledDevice: () => Promise.resolve("/dev/disk/by-partuuid/3f2a5c1e-9b7d-4e0a-8c6f-1d2e3f4a5b6c"),
    /** One blank Partition on a fake disk of its own, which the host's `createPool` resolves. */
    async blankDevice() {
      const disk = nextDisk();
      devices.addDisk({ name: disk, partitions: [{ sizeBytes: 64 * MIB, typeGuid: host.fileSystem.partitionType }] });
      const [partition] = (await devices.readLayout(disk)).partitions;
      if (partition === undefined) throw new Error(`No partition on ${disk}.`);
      return { device: `/dev/disk/by-partuuid/${partition.uuid}`, poolName: `newpool${++blanks}` };
    },
    cleanup: () => Promise.resolve(),
  };
}

export async function fakeZfsHarness(): Promise<ZfsHarness> {
  const host = new FakeZfsHost();
  const createPool = seedPools(host);
  return {
    port: host.zfs,
    async createImportedPool() {
      const { name, guid } = createPool(false);
      await host.fileSystem.importPool(guid);
      return name;
    },
    async createReadOnlyPool() {
      const { name, guid } = createPool(false);
      await host.fileSystem.importPool(guid, { readOnly: true });
      return name;
    },
    createClone: (snapshot, cloneName) => Promise.resolve(host.addClone(snapshot, cloneName)),
    cleanup: () => Promise.resolve(),
  };
}

/** Two partitions of a used disk: a quarter, then the rest but the alignment gap and the backup GPT's MiB. */
function usedDiskPartitions(sizeBytes: number) {
  const first = Math.floor(sizeBytes / 4 / MIB) * MIB;
  return [
    { sizeBytes: first, typeGuid: LINUX_DATA_TYPE },
    { sizeBytes: sizeBytes - first - 2 * MIB, typeGuid: LINUX_DATA_TYPE },
  ];
}

/** An MBR's one partition, a quarter of the disk from 1 MiB. */
function mbrDiskPartitions(sizeBytes: number) {
  return [{ startBytes: MIB, sizeBytes: Math.floor(sizeBytes / 4 / MIB) * MIB, typeGuid: LINUX_DATA_TYPE }];
}

/** `sdb`, `sdc`, …: a contract case adds a disk or two, far from `sdz`. */
function diskNames() {
  let next = "b".codePointAt(0) ?? 0;
  return () => `sd${String.fromCodePoint(next++)}`;
}

export async function fakeDiskPreparationHarness(): Promise<DiskPreparationHarness> {
  const port = new FakeDiskPreparation();
  const nextName = diskNames();
  const add = (sizeBytes: number, partitions: FakePartitionSeed[], usbLink = true, tableType?: "dos") => {
    const name = nextName();
    port.addDisk({ name, sizeBytes, partitions, usbLink, ...(tableType === undefined ? {} : { tableType }) });
    return Promise.resolve(name);
  };
  return {
    port,
    acceptsLoopDevices: false,
    addBlankDisk: (sizeBytes) => add(sizeBytes, []),
    addUsedDisk: (sizeBytes) => add(sizeBytes, usedDiskPartitions(sizeBytes)),
    addDiskWithPartitions: (sizeBytes, partitions) =>
      add(
        sizeBytes,
        partitions.map((partition) => ({ ...partition, typeGuid: LINUX_DATA_TYPE })),
      ),
    addMbrDisk: (sizeBytes) => add(sizeBytes, mbrDiskPartitions(sizeBytes), true, "dos"),
    addDiskWithoutUsbLink: (sizeBytes) => add(sizeBytes, [], false),
    usbLinkOf: (disk) => fakeWholeDiskRef(disk),
    cleanup: () => Promise.resolve(),
  };
}

const simulatedUsbLink = (disk: string) => `usb-Simulated_Disk_${disk}-0:0`;

/**
 * The real adapter on a runner that answers lsblk, wipefs, sgdisk and udevadm from simulated disks, and a `/dev` tree in
 * a temporary directory with each disk's node and `/dev/disk/by-id/` links: a `usb-` link to the disk and its
 * partition's `-part1` link, or only an `ata-` and a `wwn-` link for a disk not behind USB.
 */
export async function simulatedDiskPreparationHarness(): Promise<DiskPreparationHarness & { readonly simulator: DiskSimulator }> {
  const simulator = new DiskSimulator();
  const devRoot = await makeTempDirectory();
  const byId = path.join(devRoot, "disk/by-id");
  await mkdir(byId, { recursive: true });
  const nextName = diskNames();
  const add = async (sizeBytes: number, partitions?: SimulatedPartitionSeed[], usb = true, tableType?: "dos") => {
    const name = nextName();
    simulator.addDisk(name, sizeBytes, partitions, tableType === undefined ? {} : { tableType });
    await writeFile(path.join(devRoot, name), "");
    await writeFile(path.join(devRoot, `${name}1`), "");
    const links = usb
      ? { [simulatedUsbLink(name)]: name, [`${simulatedUsbLink(name)}-part1`]: `${name}1` }
      : { [`ata-Simulated_Disk_${name}`]: name, [`wwn-0x5000${name}`]: name };
    for (const [link, target] of Object.entries(links)) await symlink(`../../${target}`, path.join(byId, link));
    return name;
  };
  return {
    simulator,
    port: new RealDiskPreparationPort({ runner: simulator.runner, blockDevices: { devRoot } }),
    acceptsLoopDevices: false,
    addBlankDisk: (sizeBytes) => add(sizeBytes),
    addUsedDisk: (sizeBytes) => add(sizeBytes, usedDiskPartitions(sizeBytes)),
    addDiskWithPartitions: (sizeBytes, partitions) =>
      add(
        sizeBytes,
        partitions.map((partition) => ({ ...partition, typeGuid: LINUX_DATA_TYPE })),
      ),
    addMbrDisk: (sizeBytes) => add(sizeBytes, mbrDiskPartitions(sizeBytes), true, "dos"),
    addDiskWithoutUsbLink: (sizeBytes) => add(sizeBytes, undefined, false),
    usbLinkOf: (disk) => `/dev/disk/by-id/${simulatedUsbLink(disk)}`,
    cleanup: () => rm(devRoot, { recursive: true, force: true }),
  };
}

async function readTree(root: string, relative = ""): Promise<Record<string, number>> {
  const tree: Record<string, number> = {};
  for (const entry of await readdir(path.join(root, relative), { withFileTypes: true })) {
    const entryPath = path.join(relative, entry.name);
    if (entry.isDirectory()) Object.assign(tree, await readTree(root, entryPath));
    else tree[entryPath] = (await stat(path.join(root, entryPath))).size;
  }
  return tree;
}

function sizes(files: Record<string, string>): Record<string, number> {
  return Object.fromEntries(Object.entries(files).map(([file, content]) => [file, Buffer.byteLength(content)]));
}

async function write(directory: string, files: Record<string, string>): Promise<void> {
  await rm(directory, { recursive: true, force: true });
  await mkdir(directory, { recursive: true });
  for (const [file, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(directory, file)), { recursive: true });
    await writeFile(path.join(directory, file), content);
  }
}

export async function fakeRsyncHarness(): Promise<RsyncHarness> {
  const port = new FakeRsyncPort();
  return {
    port,
    sourceDirectory: "/src",
    destinationDirectory: "/dst",
    writeSource: (files) => Promise.resolve(port.setTree("/src", sizes(files))),
    writeDestination: (files) => Promise.resolve(port.setTree("/dst", sizes(files))),
    readDestination: () => Promise.resolve(port.tree("/dst") ?? {}),
    cleanup: () => Promise.resolve(),
  };
}

export async function realRsyncHarness(): Promise<RsyncHarness> {
  const root = await makeTempDirectory();
  const sourceDirectory = path.join(root, "src");
  const destinationDirectory = path.join(root, "dst");
  return {
    port: new RealRsyncPort({ runner: createCommandRunner() }),
    sourceDirectory,
    destinationDirectory,
    writeSource: (files) => write(sourceDirectory, files),
    writeDestination: (files) => write(destinationDirectory, files),
    readDestination: async () => readTree(destinationDirectory).catch(() => ({})),
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}
