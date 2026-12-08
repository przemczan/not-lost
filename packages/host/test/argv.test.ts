import { describe, expect, it } from "vitest";
import {
  DiskPreparationFailed,
  InvalidBlockDevice,
  InvalidDatasetProperty,
  InvalidDatasetTarget,
  InvalidPoolName,
  InvalidZvolSize,
  SmbOperationFailed,
  ZfsOperationFailed,
} from "../src/errors.ts";
import {
  INVALID_DEVICE_REFS,
  INVALID_EXISTING_POOL_NAMES,
  INVALID_MEMBER_REFS,
  INVALID_NEW_POOL_NAMES,
} from "../src/contract/fileSystem.contract.ts";
import { MIB } from "../src/ports/diskPreparation.ts";
import { newPoolNameProblem } from "../src/ports/fileSystem.ts";
import { RealDiskPreparationPort } from "../src/real/diskPreparation.ts";
import { DISK_READ_TIMEOUT_MS, DISK_WRITE_TIMEOUT_MS, UDEV_SETTLE_TIMEOUT_MS, ZFS_POOL_TIMEOUT_MS } from "../src/real/timeouts.ts";
import { RealSmbPort, mountArgv } from "../src/real/smb.ts";
import { RealRsyncPort, rsyncArgv } from "../src/real/rsync.ts";
import { RealZfsPort } from "../src/real/zfs.ts";
import { ZfsFileSystem } from "../src/real/zfsFileSystem.ts";
import { fixtureAsTempFile, readFixture } from "./support/fixture.ts";
import { DiskSimulator } from "./support/diskSimulator.ts";
import { RecordingRunner } from "./support/recordingRunner.ts";

const PASSWORD = "p4ss w0rd; $(rm -rf /)";

describe("rsync argv", () => {
  const request = { source: "/mnt/share", destination: "/tank/data", mirror: true, excludes: ["*.tmp", "Thumbs.db"], dryRun: true };

  it("is archive, partial in its own folder, exact stats, progress and itemized output, with no -h", () => {
    expect(rsyncArgv(request)).toEqual([
      "rsync",
      "-a",
      "--partial-dir=.rsync-partial",
      "--stats",
      "--info=progress2",
      "--out-format=%i %n",
      "--delete",
      "--dry-run",
      "--exclude=*.tmp",
      "--exclude=Thumbs.db",
      "--",
      "/mnt/share/",
      "/tank/data",
    ]);
  });

  it("leaves out --delete and --dry-run when they are off, and does not double the slash", () => {
    const argv = rsyncArgv({ ...request, source: "/mnt/share/", mirror: false, dryRun: false, excludes: [] });
    expect(argv).not.toContain("--delete");
    expect(argv).not.toContain("--dry-run");
    expect(argv.slice(-3)).toEqual(["--", "/mnt/share/", "/tank/data"]);
    expect(argv.some((argument) => /^-[a-z]*h/.test(argument))).toBe(false);
  });

  it("gives an exclude that looks like an option as one --exclude= element", () => {
    expect(rsyncArgv({ ...request, excludes: ["--delete-after"] })).toContain("--exclude=--delete-after");
  });

  it("starts rsync through the runner and gives the result its stats", async () => {
    const runner = new RecordingRunner();
    const run = new RealRsyncPort({ runner }).start(request);
    await expect(run.result).resolves.toMatchObject({ exitCode: 0, cancelled: false });
    expect(runner.argvs[0]).toEqual(rsyncArgv(request));
  });
});

describe("SMB mount", () => {
  const request = { unc: "//nas.local/photos", mountPoint: "/mnt/photos", username: "alice", password: PASSWORD };

  it("mounts read-only and passes the credentials only through the environment", async () => {
    const runner = new RecordingRunner();
    await new RealSmbPort({ runner, mountInfoPath: fixtureAsTempFile("mountinfo/mountinfo.txt") }).mount(request);
    const [call] = runner.calls;
    expect(call?.argv).toEqual(["mount.cifs", "//nas.local/photos", "/mnt/photos", "-o", "ro"]);
    expect(call?.options.env).toEqual({ USER: "alice", PASSWD: PASSWORD });
    expect(JSON.stringify(call?.argv)).not.toContain(PASSWORD);
  });

  it("adds the domain, which is not a secret, to the options", () => {
    expect(mountArgv({ ...request, domain: "HOME" })).toEqual(["mount.cifs", "//nas.local/photos", "/mnt/photos", "-o", "ro,domain=HOME"]);
  });

  it("refuses a domain that would add mount options", () => {
    expect(() => mountArgv({ ...request, domain: "HOME,rw" })).toThrow(TypeError);
  });

  it("keeps mount.cifs's message intact when the password is empty", async () => {
    const runner = new RecordingRunner().reply({ exitCode: 32, stderr: "mount error(13): Permission denied" });
    const failure = await new RealSmbPort({ runner, mountInfoPath: fixtureAsTempFile("mountinfo/mountinfo.txt") })
      .mount({ ...request, mountPoint: "/mnt/free", password: "" })
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({ reason: "authentication-failed", message: "mount error(13): Permission denied" });
  });

  it.each([
    ["mount error(13): Permission denied", "authentication-failed"],
    ["mount error(113): could not connect to 192.168.1.9Unable to find suitable address.", "unreachable"],
    ["mount error(22): Invalid argument", "mount-failed"],
  ])("maps %s to %s and keeps the password out of the message", async (stderr, reason) => {
    const runner = new RecordingRunner().reply({ exitCode: 32, stderr: `${stderr} ${PASSWORD}` });
    const failure = await new RealSmbPort({ runner, mountInfoPath: fixtureAsTempFile("mountinfo/mountinfo.txt") })
      .mount({ ...request, mountPoint: "/mnt/free" })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SmbOperationFailed);
    expect(failure).toMatchObject({ reason });
    expect((failure instanceof Error ? failure : new Error("not an Error")).message).not.toContain(PASSWORD);
  });

  it("refuses a mount point that is already mounted, without running mount.cifs", async () => {
    const runner = new RecordingRunner();
    const port = new RealSmbPort({ runner, mountInfoPath: fixtureAsTempFile("mountinfo/mountinfo.txt") });
    await expect(port.mount({ ...request, mountPoint: "/mnt/share" })).rejects.toMatchObject({ reason: "already-mounted" });
    expect(runner.calls).toEqual([]);
  });

  it("unmounts with umount", async () => {
    const runner = new RecordingRunner();
    await new RealSmbPort({ runner }).unmount("/mnt/photos");
    expect(runner.argvs).toEqual([["umount", "/mnt/photos"]]);
  });
});

describe("ZFS file system argv", () => {
  it("lists importable pools, searching the given directories", async () => {
    const { runner, port } = fileSystemSetup(readFixture("zpool/import-none.txt"));
    await port.listImportablePools();
    await new ZfsFileSystem({ runner, deviceDirectories: ["/tmp/pools"] }).listImportablePools();
    expect(runner.argvs).toEqual([
      ["zpool", "import"],
      ["zpool", "import", "-d", "/tmp/pools"],
    ]);
  });

  it("lists imported pools with zpool list and one zpool status of them all", async () => {
    const list = readFixture("zpool/list-hp.txt");
    const runner = new RecordingRunner().reply({ stdout: list }).reply({ stdout: "" });
    // A pool missing from the status, such as one exported in between, gets no devices.
    expect((await new ZfsFileSystem({ runner }).listImportedPools()).map((pool) => pool.devices)).toEqual([[], []]);
    expect(runner.argvs).toEqual([
      ["zpool", "list", "-Hp", "-o", "name,guid,size,allocated,free,health,readonly"],
      ["zpool", "status", "-P", "-L"],
    ]);
  });

  it("runs no zpool status when no pool is imported", async () => {
    const runner = new RecordingRunner().reply({ stdout: "" });
    expect(await new ZfsFileSystem({ runner }).listImportedPools()).toEqual([]);
    expect(runner.argvs).toEqual([["zpool", "list", "-Hp", "-o", "name,guid,size,allocated,free,health,readonly"]]);
  });

  it("imports by GUID, forces only when asked, and imports read-only never forced", async () => {
    const { runner, port } = fileSystemSetup();
    await port.importPool("123");
    await port.importPool("123", { force: true });
    await port.importPool("123", { readOnly: true });
    await new ZfsFileSystem({ runner, deviceDirectories: ["/tmp/pools"] }).importPool("123", { readOnly: true });
    expect(runner.argvs).toEqual([
      ["zpool", "import", "123"],
      ["zpool", "import", "-f", "123"],
      ["zpool", "import", "-o", "readonly=on", "123"],
      ["zpool", "import", "-o", "readonly=on", "-d", "/tmp/pools", "123"],
    ]);
  });

  it("raises PoolInUseElsewhere with ZFS's message", async () => {
    const runner = new RecordingRunner().reply({ exitCode: 1, stderr: readFixture("zfs/stderr-in-use-elsewhere.txt") });
    const failure = await new ZfsFileSystem({ runner }).importPool("123").catch((error: unknown) => error);
    expect(failure).toMatchObject({ name: "PoolInUseElsewhere", reason: "in-use-elsewhere" });
    expect((failure instanceof Error ? failure : new Error("not an Error")).message).toContain("previously in use from another system");
  });

  it("lists datasets, mounts, unmounts and exports by name", async () => {
    const { runner, port } = fileSystemSetup(readFixture("zfs/list-datasets.txt"));
    await port.listDatasets("tank");
    await port.mountDataset("tank/data");
    await port.unmountDataset("tank/data");
    await port.exportPool("tank");
    expect(runner.argvs).toEqual([
      [
        "zfs",
        "list",
        "-Hp",
        "-r",
        "-t",
        "filesystem,volume",
        "-o",
        "name,type,mounted,mountpoint,canmount,encryption,used,available,compression,quota,readonly,volsize,refreservation",
        "tank",
      ],
      ["zfs", "mount", "tank/data"],
      ["zfs", "unmount", "tank/data"],
      ["zpool", "export", "tank"],
    ]);
  });

  describe("create, rename and destroy a dataset", () => {
    it("creates with zfs create, never -p, and renames with zfs rename, never -f, -r or -p", async () => {
      const { runner, port } = fileSystemSetup();
      await port.createDataset("tank/data/new");
      await port.renameDataset("tank/data", "tank/archive/data");
      expect(runner.argvs).toEqual([
        ["zfs", "create", "tank/data/new"],
        ["zfs", "rename", "tank/data", "tank/archive/data"],
      ]);
      expect(forbidden(runner.argvs[0], ["p"])).toBe(false);
      expect(forbidden(runner.argvs[1], ["f", "r", "p"])).toBe(false);
    });

    it("turns a refused create or rename into ZfsOperationFailed with ZFS's message", async () => {
      const exists = new RecordingRunner().reply({ exitCode: 1, stderr: "cannot create 'tank/data': dataset already exists\n" });
      await expect(new ZfsFileSystem({ runner: exists }).createDataset("tank/data")).rejects.toMatchObject({
        name: "ZfsOperationFailed",
        reason: "exists",
        message: "cannot create 'tank/data': dataset already exists",
      });
      const parent = new RecordingRunner().reply({ exitCode: 1, stderr: "cannot rename to 'tank/x/data': parent does not exist\n" });
      await expect(new ZfsFileSystem({ runner: parent }).renameDataset("tank/data", "tank/x/data")).rejects.toMatchObject({
        reason: "not-found",
      });
    });

    it("creates a zvol with zfs create -V, -s only when sparse, never -p, -b or -f", async () => {
      const { runner, port } = fileSystemSetup();
      await port.createZvol("tank/vol", 1073741824, { sparse: false });
      await port.createZvol("tank/thin", 1073741824, { sparse: true });
      expect(runner.argvs).toEqual([
        ["zfs", "create", "-V", "1073741824", "tank/vol"],
        ["zfs", "create", "-V", "1073741824", "-s", "tank/thin"],
      ]);
      for (const argv of runner.argvs) expect(forbidden(argv, ["p", "b", "f"])).toBe(false);
    });

    it("turns a refused zvol create into ZfsOperationFailed with ZFS's message, out of space included", async () => {
      const exists = new RecordingRunner().reply({ exitCode: 1, stderr: "cannot create 'tank/vol': dataset already exists\n" });
      await expect(new ZfsFileSystem({ runner: exists }).createZvol("tank/vol", 1048576, { sparse: true })).rejects.toMatchObject({
        reason: "exists",
      });
      const full = new RecordingRunner().reply({ exitCode: 1, stderr: "cannot create 'tank/vol': out of space\n" });
      await expect(new ZfsFileSystem({ runner: full }).createZvol("tank/vol", 1048576, { sparse: false })).rejects.toMatchObject({
        name: "ZfsOperationFailed",
        message: "cannot create 'tank/vol': out of space",
      });
    });

    it("resizes a zvol after reading its type, with zfs set volsize", async () => {
      const runner = new RecordingRunner().reply({ stdout: "volume\n" });
      await new ZfsFileSystem({ runner }).resizeZvol("tank/vol", 2147483648);
      expect(runner.argvs).toEqual([
        ["zfs", "get", "-Hp", "-o", "value", "type", "tank/vol"],
        ["zfs", "set", "volsize=2147483648", "tank/vol"],
      ]);
    });

    it("refuses to resize a filesystem, setting nothing", async () => {
      const runner = new RecordingRunner().reply({ stdout: "filesystem\n" });
      await expect(new ZfsFileSystem({ runner }).resizeZvol("tank/data", 1048576)).rejects.toBeInstanceOf(InvalidDatasetTarget);
      expect(runner.argvs).toEqual([["zfs", "get", "-Hp", "-o", "value", "type", "tank/data"]]);
    });

    it.each([0, -1048576, 1048577, 524288, 1.5 * 1048576, Number.NaN, Number.MAX_VALUE])(
      "refuses the zvol size %j before running anything",
      async (sizeBytes) => {
        const runner = new RecordingRunner();
        const port = new ZfsFileSystem({ runner });
        await expect(port.createZvol("tank/vol", sizeBytes, { sparse: false })).rejects.toBeInstanceOf(InvalidZvolSize);
        await expect(port.resizeZvol("tank/vol", sizeBytes)).rejects.toBeInstanceOf(InvalidZvolSize);
        expect(runner.calls).toEqual([]);
      },
    );

    it("previews a destroy with the type listing and zfs destroy -r -nvp, and destroys with -r, never -R or -f", async () => {
      const plan = readFixture("zfs/destroy-r-nvp.txt");
      const types = readFixture("zfs/list-destroy-types.txt");
      const runner = new RecordingRunner()
        .reply({ stdout: types })
        .reply({ stdout: plan })
        .reply({ stdout: types })
        .reply({ stdout: plan });
      const port = new ZfsFileSystem({ runner });
      const preview = await port.destroy("tank/data", { dryRun: true });
      expect(await port.destroy("tank/data", { dryRun: false })).toEqual(preview);
      expect(preview).toMatchObject({ ok: true, message: null, reclaimBytes: 5368721408 });
      expect(preview.candidates).toContainEqual({ name: "tank/data/disk", type: "zvol" });
      const typesArgv = ["zfs", "list", "-Hp", "-r", "-t", "filesystem,volume", "-o", "name,type", "tank/data"];
      expect(runner.argvs).toEqual([
        typesArgv,
        ["zfs", "destroy", "-r", "-nvp", "tank/data"],
        typesArgv,
        ["zfs", "destroy", "-r", "-nvp", "tank/data"],
        ["zfs", "destroy", "-r", "tank/data"],
      ]);
      const destroys = runner.argvs.filter((argv) => argv[1] === "destroy");
      expect(destroys.every((argv) => argv.includes("-r") && !forbidden(argv, ["R", "f"]))).toBe(true);
      expect(runner.calls.at(-1)?.options.timeoutMs).toBe(ZFS_POOL_TIMEOUT_MS);
    });

    it("answers a refused destroy with ok false and ZFS's message, running nothing after the failing step", async () => {
      const stderr = readFixture("zfs/stderr-dependent-clones.txt");
      const atPreview = new RecordingRunner().reply({ stdout: readFixture("zfs/list-destroy-types.txt") }).reply({ exitCode: 1, stderr });
      expect(await new ZfsFileSystem({ runner: atPreview }).destroy("tank/data", { dryRun: false })).toEqual({
        candidates: [],
        reclaimBytes: 0,
        ok: false,
        message: stderr.trim(),
      });
      expect(atPreview.argvs).toHaveLength(2);
      const missing = new RecordingRunner().reply(failed("stderr-not-found.txt"));
      expect(await new ZfsFileSystem({ runner: missing }).destroy("tank/nope", { dryRun: true })).toMatchObject({
        ok: false,
        message: "cannot open 'nope': dataset does not exist",
      });
      const busy = new RecordingRunner()
        .reply({ stdout: readFixture("zfs/list-destroy-types.txt") })
        .reply({ stdout: readFixture("zfs/destroy-r-nvp.txt") })
        .reply(failed("stderr-busy.txt"));
      expect(await new ZfsFileSystem({ runner: busy }).destroy("tank/data", { dryRun: false })).toMatchObject({
        ok: false,
        candidates: [],
      });
    });

    it.each(["tank", "", "tank@snap", "tank/data@snap", "tank/data#mark", "tank//data", "tank/data/", "-R"])(
      "refuses to destroy %j before running anything",
      async (target) => {
        const runner = new RecordingRunner();
        for (const dryRun of [true, false]) {
          await expect(new ZfsFileSystem({ runner }).destroy(target, { dryRun })).rejects.toBeInstanceOf(InvalidDatasetTarget);
        }
        expect(runner.calls).toEqual([]);
      },
    );
  });

  describe("dataset properties", () => {
    it("reads a dataset's properties and its parent's in one zfs get", async () => {
      const { runner, port } = fileSystemSetup(readFixture("zfs/get-properties-dataset.txt"));
      expect(await port.getProperties("tank/data/child")).toMatchObject({ quotaBytes: { value: 10737418240, source: "local" } });
      expect(runner.argvs).toEqual([[...GET_PROPERTIES, "tank/data/child", "tank/data"]]);
    });

    it("reads a pool's root alone, its default compression from zfs version, which it reads only once", async () => {
      const root = { stdout: readFixture("zfs/get-properties-root.txt") };
      const runner = new RecordingRunner()
        .reply(root)
        .reply({ stdout: readFixture("zfs/version-pve.txt") })
        .reply(root);
      const port = new ZfsFileSystem({ runner });
      expect((await port.getProperties("tank")).compression).toMatchObject({ value: "lz4", valueIfInherited: "on" });
      expect((await port.getProperties("tank")).compression).toMatchObject({ valueIfInherited: "on" });
      expect(runner.argvs).toEqual([
        [...GET_PROPERTIES, "tank"],
        ["zfs", "version"],
        [...GET_PROPERTIES, "tank"],
      ]);
    });

    it("sets every value in one zfs set and inherits each property in its own zfs inherit, never -r", async () => {
      const runner = new RecordingRunner().reply({ stdout: "filesystem\n" });
      await new ZfsFileSystem({ runner }).setProperties("tank/data", {
        compression: "zstd",
        readOnly: true,
        quotaBytes: 1073741824,
        reservationBytes: null,
        mountpoint: "inherit",
        accessTime: "inherit",
      });
      expect(runner.argvs).toEqual([
        typeArgv("tank/data"),
        ["zfs", "set", "compression=zstd", "readonly=on", "quota=1073741824", "reservation=none", "tank/data"],
        ["zfs", "inherit", "mountpoint", "tank/data"],
        ["zfs", "inherit", "atime", "tank/data"],
      ]);
      expect(runner.argvs.some((argv) => forbidden(argv, ["r"]))).toBe(false);
    });

    it("sets a quota or a reservation to none to inherit it, as ZFS never inherits them, and a mountpoint to none", async () => {
      const runner = new RecordingRunner().reply({ stdout: "filesystem\n" });
      await new ZfsFileSystem({ runner }).setProperties("tank/data", {
        quotaBytes: "inherit",
        reservationBytes: "inherit",
        mountpoint: null,
      });
      expect(runner.argvs.slice(1)).toEqual([["zfs", "set", "quota=none", "reservation=none", "mountpoint=none", "tank/data"]]);
    });

    it("reads no type for what a zvol has too, and runs nothing for no change", async () => {
      const { runner, port } = fileSystemSetup();
      await port.setProperties("tank/vm", { compression: "off", readOnly: "inherit" });
      await port.setProperties("tank/vm", {});
      expect(runner.argvs).toEqual([
        ["zfs", "set", "compression=off", "tank/vm"],
        ["zfs", "inherit", "readonly", "tank/vm"],
      ]);
    });

    it("refuses a zvol's quota or mountpoint after reading only its type, setting nothing", async () => {
      for (const changes of [{ quotaBytes: 1024, compression: "lz4" }, { mountpoint: "/srv/vm" }, { accessTime: false }]) {
        const runner = new RecordingRunner().reply({ stdout: "volume\n" });
        await expect(new ZfsFileSystem({ runner }).setProperties("tank/vm", changes)).rejects.toBeInstanceOf(InvalidDatasetProperty);
        expect(runner.argvs).toEqual([typeArgv("tank/vm")]);
      }
    });

    it.each([
      { mountpoint: "legacy" },
      { mountpoint: "srv/data" },
      { mountpoint: "none" },
      { quotaBytes: -1 },
      { reservationBytes: 1.5 },
      { compression: "lz4 readonly=on" },
      { compression: "" },
    ])("never sends %j, refusing it before running anything", async (changes) => {
      const runner = new RecordingRunner();
      const port = new ZfsFileSystem({ runner });
      await expect(port.setProperties("tank/data", changes)).rejects.toBeInstanceOf(InvalidDatasetProperty);
      await expect(port.createDataset("tank/data/new", changes)).rejects.toBeInstanceOf(InvalidDatasetProperty);
      expect(runner.calls).toEqual([]);
    });

    it("creates with -o for each value set, leaving inherited ones out, and never -p", async () => {
      const { runner, port } = fileSystemSetup();
      await port.createDataset("tank/data/new", { compression: "lz4", quotaBytes: 1073741824, mountpoint: "inherit", accessTime: false });
      expect(runner.argvs).toEqual([
        ["zfs", "create", "-o", "compression=lz4", "-o", "quota=1073741824", "-o", "atime=off", "tank/data/new"],
      ]);
      expect(forbidden(runner.argvs[0], ["p"])).toBe(false);
    });

    it("turns a refused set into ZfsOperationFailed with ZFS's message", async () => {
      const runner = new RecordingRunner().reply({ exitCode: 1, stderr: "cannot open 'tank/nope': dataset does not exist\n" });
      await expect(new ZfsFileSystem({ runner }).setProperties("tank/nope", { readOnly: true })).rejects.toMatchObject({
        name: "ZfsOperationFailed",
        reason: "not-found",
      });
    });

    it("offers lz4 first, and not off", () => {
      const algorithms = new ZfsFileSystem({ runner: new RecordingRunner() }).compressionAlgorithms();
      expect(algorithms).toEqual(["lz4", "zstd", "gzip", "zle", "lzjb"]);
    });
  });

  it("turns other failures into ZfsOperationFailed with a reason", async () => {
    const runner = new RecordingRunner().reply({ exitCode: 1, stderr: readFixture("zfs/stderr-busy.txt") });
    await expect(new ZfsFileSystem({ runner }).exportPool("tank")).rejects.toMatchObject({ reason: "busy" });
    await expect(
      new ZfsFileSystem({ runner: new RecordingRunner().reply({ exitCode: 1, stderr: "x" }) }).exportPool("tank"),
    ).rejects.toBeInstanceOf(ZfsOperationFailed);
  });

  it("clears a device's labels with zpool labelclear -f on its stable path", async () => {
    const { runner, port } = fileSystemSetup();
    await port.clearLabels("/dev/disk/by-partuuid/7d1f3c2a-9e84-4b16-b0a5-63e2c8f4d917");
    await port.clearLabels("/dev/disk/by-id/usb-WD_Elements_1234-0:0-part1");
    expect(runner.argvs).toEqual([
      ["zpool", "labelclear", "-f", "/dev/disk/by-partuuid/7d1f3c2a-9e84-4b16-b0a5-63e2c8f4d917"],
      ["zpool", "labelclear", "-f", "/dev/disk/by-id/usb-WD_Elements_1234-0:0-part1"],
    ]);
  });

  it("clears a destroyed pool's labels with zpool labelclear and no -f", async () => {
    const { runner, port } = fileSystemSetup();
    await port.clearDestroyedPoolLabels("/dev/disk/by-partuuid/7d1f3c2a-9e84-4b16-b0a5-63e2c8f4d917");
    expect(runner.argvs).toEqual([["zpool", "labelclear", "/dev/disk/by-partuuid/7d1f3c2a-9e84-4b16-b0a5-63e2c8f4d917"]]);
    await expect(port.clearDestroyedPoolLabels("/dev/sdb1")).rejects.toBeInstanceOf(InvalidBlockDevice);
    expect(runner.argvs).toHaveLength(1);
  });

  describe("create and destroy a pool", () => {
    const device = "/dev/disk/by-partuuid/7d1f3c2a-9e84-4b16-b0a5-63e2c8f4d917";

    it("creates with zpool create, ashift 12, lz4 and no atime, never -f, then reads the new pool back", async () => {
      const runner = new RecordingRunner()
        .reply({})
        .reply({ stdout: "other\t1\t1000\t0\t1000\tONLINE\toff\nvault\t4242\t1000\t10\t990\tONLINE\toff\n" })
        .reply({ stdout: "" });
      const pool = await new ZfsFileSystem({ runner }).createPool({ name: "vault", layout: "single", devices: [device] });
      expect(runner.argvs).toEqual([
        createArgv("vault", device),
        ["zpool", "list", "-Hp", "-o", "name,guid,size,allocated,free,health,readonly"],
        ["zpool", "status", "-P", "-L"],
      ]);
      expect(runner.calls[0]?.options.timeoutMs).toBe(ZFS_POOL_TIMEOUT_MS);
      expect(pool).toMatchObject({ name: "vault", guid: "4242", health: "ONLINE" });
      expect(runner.argvs.flat()).not.toContain("-f");
    });

    it("creates on a whole disk's by-id link as it is", async () => {
      const wholeDisk = "/dev/disk/by-id/usb-WD_Elements_1234-0:0";
      const runner = new RecordingRunner().reply({}).reply({ stdout: "vault\t4242\t1000\t10\t990\tONLINE\toff\n" }).reply({ stdout: "" });
      await new ZfsFileSystem({ runner }).createPool({ name: "vault", layout: "single", devices: [wholeDisk] });
      expect(runner.argvs[0]).toEqual(createArgv("vault", wholeDisk));
      expect(forbidden(runner.argvs[0], ["f"])).toBe(false);
    });

    it("turns a refused create into ZfsOperationFailed with ZFS's message, reading nothing back", async () => {
      const runner = new RecordingRunner().reply({ exitCode: 1, stderr: "cannot create 'vault': pool already exists\n" });
      await expect(new ZfsFileSystem({ runner }).createPool({ name: "vault", layout: "single", devices: [device] })).rejects.toMatchObject({
        name: "ZfsOperationFailed",
        reason: "exists",
        message: "cannot create 'vault': pool already exists",
      });
      expect(runner.argvs).toHaveLength(1);
    });

    it("destroys with zpool destroy, never -f, and takes an existing pool's name a new pool can't have", async () => {
      const { runner, port } = fileSystemSetup();
      await port.destroyPool("vault");
      await port.destroyPool("old pool");
      expect(runner.argvs).toEqual([
        ["zpool", "destroy", "vault"],
        ["zpool", "destroy", "old pool"],
      ]);
      expect(runner.calls.map((call) => call.options.timeoutMs)).toEqual([ZFS_POOL_TIMEOUT_MS, ZFS_POOL_TIMEOUT_MS]);
    });

    it("turns a busy destroy into ZfsOperationFailed with ZFS's message", async () => {
      const runner = new RecordingRunner().reply({ exitCode: 1, stderr: "cannot unmount '/vault': pool or dataset is busy\n" });
      await expect(new ZfsFileSystem({ runner }).destroyPool("vault")).rejects.toMatchObject({
        name: "ZfsOperationFailed",
        reason: "busy",
      });
    });

    it.each(INVALID_NEW_POOL_NAMES)("runs nothing to create a pool named %j", async (name) => {
      const { runner, port } = fileSystemSetup();
      await expect(port.createPool({ name, layout: "single", devices: [device] })).rejects.toBeInstanceOf(InvalidPoolName);
      expect(runner.argvs).toEqual([]);
    });

    it.each(INVALID_DEVICE_REFS)("runs nothing to create a pool on %j", async (ref) => {
      const { runner, port } = fileSystemSetup();
      await expect(port.createPool({ name: "vault", layout: "single", devices: [ref] })).rejects.toBeInstanceOf(InvalidBlockDevice);
      expect(runner.argvs).toEqual([]);
    });

    it.each(["logs", "cachepool", "specials", "dedupe"])(
      "takes %j, as ZFS keeps log, cache, special and dedup only as they are",
      (name) => {
        expect(newPoolNameProblem(name)).toBeNull();
      },
    );

    it.each(INVALID_EXISTING_POOL_NAMES)("runs nothing to destroy a pool named %j", async (name) => {
      const { runner, port } = fileSystemSetup();
      await expect(port.destroyPool(name)).rejects.toBeInstanceOf(InvalidPoolName);
      expect(runner.argvs).toEqual([]);
    });
  });

  describe("attach and replace a mirror device", () => {
    const ref = "/dev/disk/by-partuuid/7d1f3c2a-9e84-4b16-b0a5-63e2c8f4d917";
    const operations = [
      ["attach", (port: ZfsFileSystem, pool: string, member: string, device: string) => port.attachMirrorDevice(pool, member, device)],
      ["replace", (port: ZfsFileSystem, pool: string, member: string, device: string) => port.replaceMirrorDevice(pool, member, device)],
    ] as const;

    it.each(operations)("runs zpool %s on the leaf's GUID and the stable path, never -f, then reads the status", async (command, run) => {
      // Nothing resolves the path here, so no leaf is found: the command and the reads are what this checks.
      const runner = new RecordingRunner().reply({}).reply(statusOf("replacing-failing")).reply(guidStatusOf("replacing-failing"));
      await expect(run(new ZfsFileSystem({ runner }), "vault", "222333444555666777", ref)).rejects.toBeInstanceOf(ZfsOperationFailed);
      expect(runner.argvs).toEqual([
        ["zpool", command, "vault", "222333444555666777", ref],
        ["zpool", "status", "-P", "-L", "-p", "vault"],
        ["zpool", "status", "-g", "-p", "vault"],
      ]);
      expect(runner.calls[0]?.options.timeoutMs).toBe(ZFS_POOL_TIMEOUT_MS);
      expect(runner.argvs.flat()).not.toContain("-f");
      expect(runner.argvs.some((argv) => forbidden(argv, ["f"]))).toBe(false);
    });

    it.each(operations)("turns a refused %s into ZfsOperationFailed with ZFS's message, reading nothing back", async (_, run) => {
      const stderr = `cannot attach ${ref} to 222333444555666777: no such device in pool\n`;
      const runner = new RecordingRunner().reply({ exitCode: 1, stderr });
      await expect(run(new ZfsFileSystem({ runner }), "vault", "222333444555666777", ref)).rejects.toMatchObject({
        name: "ZfsOperationFailed",
        message: stderr.trim(),
      });
      expect(runner.argvs).toHaveLength(1);
    });

    it.each(operations)("runs nothing to %s with a member that isn't a vdev GUID", async (_, run) => {
      for (const member of INVALID_MEMBER_REFS) {
        const { runner, port } = fileSystemSetup();
        await expect(run(port, "vault", member, ref)).rejects.toBeInstanceOf(InvalidBlockDevice);
        expect(runner.argvs).toEqual([]);
      }
    });

    it.each(operations)("runs nothing to %s a device that isn't a stable path, or on a pool name no pool has", async (_, run) => {
      for (const device of INVALID_DEVICE_REFS) {
        const { runner, port } = fileSystemSetup();
        await expect(run(port, "vault", "222333444555666777", device)).rejects.toBeInstanceOf(InvalidBlockDevice);
        expect(runner.argvs).toEqual([]);
      }
      for (const pool of INVALID_EXISTING_POOL_NAMES) {
        const { runner, port } = fileSystemSetup();
        await expect(run(port, pool, "222333444555666777", ref)).rejects.toBeInstanceOf(InvalidPoolName);
        expect(runner.argvs).toEqual([]);
      }
    });
  });

  describe("pool status and scrub", () => {
    // Nothing resolves under this root, so a leaf's path is kept as a file's would be.
    const blockDevices = { devRoot: "/nonexistent/dev", sysfsRoot: "/nonexistent/sys" };

    it("reads both status trees and gives each leaf the vdev GUID at its position, a missing one no device", async () => {
      const runner = new RecordingRunner().reply(statusOf("degraded-missing")).reply(guidStatusOf("degraded-missing"));
      const status = await new ZfsFileSystem({ runner, blockDevices }).poolStatus("vault");
      expect(runner.argvs).toEqual([
        ["zpool", "status", "-P", "-L", "-p", "vault"],
        ["zpool", "status", "-g", "-p", "vault"],
      ]);
      expect(status).toEqual({
        state: "degraded",
        members: [
          {
            vdevGuid: "111222333444555666",
            device: "/dev/sdb1",
            state: "online",
            readErrors: 0,
            writeErrors: 0,
            checksumErrors: 0,
            replacing: null,
          },
          {
            vdevGuid: "222333444555666777",
            device: null,
            state: "unavailable",
            readErrors: 0,
            writeErrors: 0,
            checksumErrors: 0,
            replacing: null,
          },
        ],
        scan: expect.objectContaining({ kind: "scrub", state: "finished" }),
        dataErrors: 0,
        message: expect.stringContaining("could not be used"),
      });
    });

    it("reads both trees again when the pool's devices change between them, as when a replace ends", async () => {
      // The replace's old leaf is detached after the -P -L read: three leaves, then two.
      const runner = new RecordingRunner()
        .reply(statusOf("replacing-missing"))
        .reply(guidStatusOf("degraded-missing"))
        .reply(statusOf("degraded-missing"))
        .reply(guidStatusOf("degraded-missing"));
      const status = await new ZfsFileSystem({ runner, blockDevices }).poolStatus("vault");
      expect(runner.argvs).toHaveLength(4);
      expect(status.members.map((member) => member.vdevGuid)).toEqual(["111222333444555666", "222333444555666777"]);
    });

    it("gives up on a pool whose devices keep changing after three reads of both trees", async () => {
      const runner = new RecordingRunner();
      for (let read = 0; read < 3; read++) runner.reply(statusOf("replacing-missing")).reply(guidStatusOf("degraded-missing"));
      await expect(new ZfsFileSystem({ runner, blockDevices }).poolStatus("vault")).rejects.toThrow(ZfsOperationFailed);
      expect(runner.argvs).toHaveLength(6);
    });

    it("marks the old and new leaf of a missing side being replaced, the old one with no device", async () => {
      const runner = new RecordingRunner().reply(statusOf("replacing-missing")).reply(guidStatusOf("replacing-missing"));
      const status = await new ZfsFileSystem({ runner, blockDevices }).poolStatus("vault");
      expect(status.state).toBe("degraded");
      expect(status.members.map(({ vdevGuid, device, state, replacing }) => ({ vdevGuid, device, state, replacing }))).toEqual([
        { vdevGuid: "111222333444555666", device: "/dev/sdb1", state: "online", replacing: null },
        { vdevGuid: "222333444555666777", device: null, state: "unavailable", replacing: "old" },
        { vdevGuid: "333444555666777888", device: "/dev/sdd1", state: "online", replacing: "new" },
      ]);
      expect(status.scan).toMatchObject({ kind: "resilver", state: "running" });
    });

    it("fails with not-found for a pool that isn't imported", async () => {
      const runner = new RecordingRunner().reply({ exitCode: 1, stderr: "cannot open 'ghost': no such pool\n" });
      await expect(new ZfsFileSystem({ runner }).poolStatus("ghost")).rejects.toMatchObject({ reason: "not-found" });
    });

    it("starts and stops a scrub", async () => {
      const runner = new RecordingRunner().reply({}).reply({});
      const port = new ZfsFileSystem({ runner });
      await port.startScrub("tank");
      await port.stopScrub("tank");
      expect(runner.argvs).toEqual([
        ["zpool", "scrub", "tank"],
        ["zpool", "scrub", "-s", "tank"],
      ]);
    });

    it("counts a scrub already running as started, and none running as stopped", async () => {
      const runner = new RecordingRunner().reply(failed("stderr-scrub-scrubbing.txt")).reply(failed("stderr-scrub-none.txt"));
      const port = new ZfsFileSystem({ runner });
      await expect(port.startScrub("tank")).resolves.toBeUndefined();
      await expect(port.stopScrub("tank")).resolves.toBeUndefined();
    });

    it("refuses to start or stop a scrub while the pool resilvers, with ZFS's message", async () => {
      const runner = new RecordingRunner().reply(failed("stderr-scrub-resilvering.txt")).reply(failed("stderr-scrub-stop-resilvering.txt"));
      const port = new ZfsFileSystem({ runner });
      await expect(port.startScrub("tank")).rejects.toMatchObject({
        name: "ZfsOperationFailed",
        reason: "busy",
        message: "cannot scrub tank: currently resilvering",
      });
      await expect(port.stopScrub("tank")).rejects.toMatchObject({
        name: "ZfsOperationFailed",
        reason: "busy",
        message: "cannot cancel scrubbing tank: currently resilvering",
      });
    });
  });

  it.each(INVALID_DEVICE_REFS)("runs nothing to clear the labels of %j", async (device) => {
    const { runner, port } = fileSystemSetup();
    await expect(port.clearLabels(device)).rejects.toBeInstanceOf(InvalidBlockDevice);
    expect(runner.argvs).toEqual([]);
  });

  it("reads a device's label with zdb -l on its stable path, read-only", async () => {
    const device = "/dev/disk/by-partuuid/fea75610-cfdf-41d5-a3ed-1dc4df0226bd";
    const { runner, port } = fileSystemSetup(readFixture("zdb/nas-partition-destroyed.txt"));
    await expect(port.readDeviceLabel(device)).resolves.toEqual({
      poolName: "accept-b",
      poolGuid: "8695454736328299250",
      state: "destroyed",
      wholeDisk: false,
    });
    expect(runner.argvs).toEqual([["zdb", "-l", device]]);
  });

  it("reads no label where zdb fails or finds none that names a pool", async () => {
    const failed = new RecordingRunner().reply({ exitCode: 2, stdout: readFixture("zdb/label-none.txt") });
    await expect(new ZfsFileSystem({ runner: failed }).readDeviceLabel("/dev/disk/by-id/usb-WD_Elements_1234-0:0")).resolves.toBeNull();
    const { port } = fileSystemSetup(readFixture("zdb/label-spare.txt"));
    await expect(port.readDeviceLabel("/dev/disk/by-id/usb-WD_Elements_1234-0:0-part1")).resolves.toBeNull();
  });

  it.each(INVALID_DEVICE_REFS)("runs nothing to read the label of %j", async (device) => {
    const { runner, port } = fileSystemSetup();
    await expect(port.readDeviceLabel(device)).rejects.toBeInstanceOf(InvalidBlockDevice);
    expect(runner.argvs).toEqual([]);
  });
});

describe("ZFS argv", () => {
  it("snapshots recursively below the dataset with the label as a user property", async () => {
    const { runner, port } = setup();
    await port.createSnapshot("tank", "notlost-manual-1", { label: "a=b c" });
    await port.createSnapshot("tank/data", "notlost-auto-1");
    expect(runner.argvs).toEqual([
      ["zfs", "snapshot", "-r", "-o", "notlost:label=a=b c", "tank@notlost-manual-1"],
      ["zfs", "snapshot", "-r", "tank/data@notlost-auto-1"],
    ]);
  });

  it("lists snapshots as snapshots 0004 says", async () => {
    const { runner, port } = setup();
    await port.listSnapshots("tank");
    expect(runner.argvs[0]).toEqual([
      "zfs",
      "list",
      "-Hp",
      "-t",
      "snapshot",
      "-r",
      "-o",
      "name,creation,used,referenced,userrefs,notlost:label",
      "-s",
      "creation",
      "tank",
    ]);
  });

  it("destroys one dataset@name per command, never -r or -R, and a dry run uses -nvp", async () => {
    const plan = readFixture("zfs/destroy-nvp.txt");
    const runner = new RecordingRunner()
      .reply({ stdout: plan })
      .reply({ stdout: plan })
      .reply({ stdout: readFixture("zfs/destroy-nvp-combined.txt") });
    const port = new RealZfsPort({ runner });
    const targets = [
      { dataset: "tank/data", name: "a" },
      { dataset: "tank/data", name: "autosnap_2026-01-01_00:00:00_daily" },
    ];
    const dryRun = await port.destroySnapshots(targets, { dryRun: true });
    const destroyed = await port.destroySnapshots(targets, { dryRun: false });
    expect(dryRun.results[0]).toMatchObject({ dataset: "tank/data", name: "a", ok: true, reclaimBytes: 12288 });
    expect(dryRun.totalReclaimBytes).toBe(53248);
    expect(destroyed.totalReclaimBytes).toBeNull();
    expect(destroyed.results.map(({ dataset, name }) => `${dataset}@${name}`)).toEqual([
      "tank/data@a",
      "tank/data@autosnap_2026-01-01_00:00:00_daily",
    ]);
    expect(runner.argvs).toEqual([
      ["zfs", "destroy", "-nvp", "tank/data@a"],
      ["zfs", "destroy", "-nvp", "tank/data@autosnap_2026-01-01_00:00:00_daily"],
      ["zfs", "destroy", "-nvp", "tank/data@a,autosnap_2026-01-01_00:00:00_daily"],
      ["zfs", "destroy", "tank/data@a"],
      ["zfs", "destroy", "tank/data@autosnap_2026-01-01_00:00:00_daily"],
    ]);
    expect(runner.argvs.flat()).not.toContain("-r");
    expect(runner.argvs.flat()).not.toContain("-R");
  });

  it("totals a dry run with one combined dry run per dataset over only the targets whose own dry run passed", async () => {
    const plan = readFixture("zfs/destroy-nvp.txt");
    const runner = new RecordingRunner()
      .reply({ exitCode: 1, stderr: readFixture("zfs/stderr-dependent-clones.txt") })
      .reply({ stdout: plan })
      .reply({ stdout: plan })
      .reply({ stdout: plan })
      .reply({ stdout: readFixture("zfs/destroy-nvp-combined.txt") })
      .reply({ stdout: "reclaim\t100\n" });
    const targets = [
      { dataset: "tank", name: "a" },
      { dataset: "tank", name: "b" },
      { dataset: "tank/data", name: "a" },
      { dataset: "tank", name: "c" },
    ];
    const { results, totalReclaimBytes } = await new RealZfsPort({ runner }).destroySnapshots(targets, { dryRun: true });
    expect(results.map((result) => result.ok)).toEqual([false, true, true, true]);
    expect(totalReclaimBytes).toBe(53248 + 100);
    expect(runner.argvs.slice(-2)).toEqual([
      ["zfs", "destroy", "-nvp", "tank@b,c"],
      ["zfs", "destroy", "-nvp", "tank/data@a"],
    ]);
    expect(runner.argvs.flat()).not.toContain("-r");
    expect(runner.argvs.flat()).not.toContain("-R");
  });

  it("runs no combined dry run when no target passed", async () => {
    const runner = new RecordingRunner().reply({ exitCode: 1, stderr: readFixture("zfs/stderr-not-found.txt") });
    const outcome = await new RealZfsPort({ runner }).destroySnapshots([{ dataset: "tank", name: "a" }], { dryRun: true });
    expect(outcome).toMatchObject({ results: [{ ok: false }], totalReclaimBytes: null });
    expect(runner.argvs).toHaveLength(1);
  });

  it("reports a failed destroy per target with ZFS's message", async () => {
    const runner = new RecordingRunner().reply({ exitCode: 1, stderr: readFixture("zfs/stderr-dependent-clones.txt") }).reply({});
    const targets = [
      { dataset: "tank", name: "a" },
      { dataset: "tank/data", name: "a" },
    ];
    const { results } = await new RealZfsPort({ runner }).destroySnapshots(targets, { dryRun: false });
    expect(results).toEqual([
      expect.objectContaining({
        dataset: "tank",
        name: "a",
        ok: false,
        reason: "dependent-clones",
        message: expect.stringContaining("tank/clone"),
      }),
      expect.objectContaining({ dataset: "tank/data", name: "a", ok: true, message: null }),
    ]);
  });

  it("holds and releases one dataset@name with the notlost tag, never -r, and lists holds of every tag", async () => {
    const runner = new RecordingRunner()
      .reply({})
      .reply({})
      .reply({ stdout: readFixture("zfs/holds.txt") });
    const port = new RealZfsPort({ runner });
    await port.hold("tank/data", "autosnap_2026-01-01_00:00:00_daily");
    await port.release("tank/data", "autosnap_2026-01-01_00:00:00_daily");
    const holds = await port.listHolds("tank/data", "notlost-manual-20260102T000000Z");
    expect(runner.argvs).toEqual([
      ["zfs", "hold", "notlost", "tank/data@autosnap_2026-01-01_00:00:00_daily"],
      ["zfs", "release", "notlost", "tank/data@autosnap_2026-01-01_00:00:00_daily"],
      ["zfs", "holds", "-H", "tank/data@notlost-manual-20260102T000000Z"],
    ]);
    expect(runner.argvs.flat()).not.toContain("-r");
    expect(runner.argvs.flat()).not.toContain("-R");
    expect(holds.map((hold) => hold.tag)).toContain("someone-else");
  });
});

const ZFS_TYPE = "6A898CC3-1DD2-11B2-99A6-080020736631";
const LINUX_DATA_TYPE = "0FC63DAF-8483-4772-8E79-3D69D8477DE4";
const GIB = 1024 * MIB;
const lsblkArgv = (device: string) => [
  "lsblk",
  "--json",
  "--bytes",
  "-o",
  "NAME,PARTUUID,PARTTYPE,SIZE,FSTYPE,LABEL,PTTYPE,START,LOG-SEC",
  `/dev/${device}`,
];
const readSignaturesArgv = (device: string) => ["wipefs", "--no-act", "--json", `/dev/${device}`];
const usedDisk = (simulator: DiskSimulator, name: string) =>
  simulator.addDisk(name, 4 * GIB, [
    { sizeBytes: GIB, typeGuid: ZFS_TYPE, fileSystem: "zfs_member", label: "vault" },
    { sizeBytes: 2 * GIB, typeGuid: LINUX_DATA_TYPE, fileSystem: "ext4" },
  ]);

describe("disk preparation argv", () => {
  it("reads the table with lsblk, then the signatures of the disk and each partition with wipefs", async () => {
    const ext4 = JSON.stringify({ signatures: [{ device: "sdb2", offset: "0x438", type: "ext4", uuid: null, label: "photos" }] });
    const runner = new RecordingRunner()
      .reply({ stdout: readFixture("lsblk/gpt-zfs-ext4.txt") })
      .reply({ stdout: readFixture("wipefs/disk-gpt.txt") })
      .reply({ stdout: readFixture("wipefs/partition-zfs-member.txt") })
      .reply({ stdout: ext4 });
    const layout = await new RealDiskPreparationPort({ runner }).readLayout("sdb");
    expect(runner.argvs).toEqual([lsblkArgv("sdb"), readSignaturesArgv("sdb"), readSignaturesArgv("sdb1"), readSignaturesArgv("sdb2")]);
    expect(runner.calls.map((call) => call.options.timeoutMs)).toEqual([
      DISK_READ_TIMEOUT_MS,
      DISK_READ_TIMEOUT_MS,
      DISK_READ_TIMEOUT_MS,
      DISK_READ_TIMEOUT_MS,
    ]);
    expect(layout.tableType).toBe("gpt");
    expect(layout.partitions.map(({ number, typeGuid, fileSystem }) => ({ number, typeGuid, fileSystem }))).toEqual([
      { number: 1, typeGuid: ZFS_TYPE, fileSystem: "zfs_member" },
      { number: 2, typeGuid: LINUX_DATA_TYPE, fileSystem: "ext4" },
    ]);
    expect(layout.signatures.map(({ device, type }) => `${type} on ${device}`)).toEqual([
      "gpt on sdb",
      "gpt on sdb",
      "PMBR on sdb",
      "zfs_member on sdb1",
      "zfs_member on sdb1",
      "ext4 on sdb2",
    ]);
  });

  it("wipes each partition, then the disk, zaps both GPTs, waits for udev and reads the disk back", async () => {
    const simulator = new DiskSimulator();
    usedDisk(simulator, "sdb");
    await new RealDiskPreparationPort({ runner: simulator.runner }).wipe("sdb");
    expect(simulator.runner.argvs).toEqual([
      lsblkArgv("sdb"),
      ["wipefs", "--all", "/dev/sdb1"],
      ["wipefs", "--all", "/dev/sdb2"],
      ["wipefs", "--all", "/dev/sdb"],
      ["sgdisk", "--zap-all", "/dev/sdb"],
      ["udevadm", "settle"],
      lsblkArgv("sdb"),
      readSignaturesArgv("sdb"),
    ]);
  });

  it("fails a wipe that leaves a signature", async () => {
    const runner = new RecordingRunner().replyAlways((argv) => {
      if (argv[0] === "lsblk") return { stdout: readFixture("lsblk/blank.txt") };
      if (argv.includes("--no-act")) return { stdout: readFixture("wipefs/disk-gpt.txt") };
      return {};
    });
    const failure = await new RealDiskPreparationPort({ runner }).wipe("sdb").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(DiskPreparationFailed);
    expect(failure).toMatchObject({ disk: "sdb", reason: "wipe-incomplete", message: expect.stringContaining("PMBR on sdb") });
  });

  it("writes the whole table in one sgdisk run, types upper case, then waits for udev and reads the partitions back", async () => {
    const simulator = new DiskSimulator();
    simulator.addDisk("sdb", 4 * GIB);
    const written = await new RealDiskPreparationPort({ runner: simulator.runner }).writePartitionTable("sdb", [
      { sizeBytes: GIB, typeGuid: ZFS_TYPE },
      { sizeBytes: "rest", typeGuid: LINUX_DATA_TYPE.toLowerCase() },
    ]);
    expect(simulator.runner.argvs).toEqual([
      lsblkArgv("sdb"),
      readSignaturesArgv("sdb"),
      ["sgdisk", "--clear", "--new=1:0:+1024M", `--typecode=1:${ZFS_TYPE}`, "--new=2:0:0", `--typecode=2:${LINUX_DATA_TYPE}`, "/dev/sdb"],
      ["udevadm", "settle"],
      lsblkArgv("sdb"),
    ]);
    expect(simulator.runner.calls.map((call) => call.options.timeoutMs).slice(2, 4)).toEqual([
      DISK_WRITE_TIMEOUT_MS,
      UDEV_SETTLE_TIMEOUT_MS,
    ]);
    expect(written.map(({ number, typeGuid }) => ({ number, typeGuid }))).toEqual([
      { number: 1, typeGuid: ZFS_TYPE },
      { number: 2, typeGuid: LINUX_DATA_TYPE },
    ]);
  });

  it("adds a partition into free space with one sgdisk run in logical sectors, never a new table, then reads it back", async () => {
    const simulator = new DiskSimulator();
    simulator.addDisk("sdb", 4 * GIB, [{ sizeBytes: GIB, typeGuid: ZFS_TYPE, fileSystem: "zfs_member", label: "vault" }]);
    const port = new RealDiskPreparationPort({ runner: simulator.runner });
    const before = await port.readLayout("sdb");
    expect(before.freeSpaces).toEqual([{ startBytes: GIB + MIB, sizeBytes: 3 * GIB - 2 * MIB }]);
    simulator.runner.calls.length = 0;
    const added = await port.addPartition("sdb", { startBytes: GIB + MIB, sizeBytes: GIB, typeGuid: ZFS_TYPE.toLowerCase() });
    expect(simulator.runner.argvs).toEqual([
      lsblkArgv("sdb"),
      readSignaturesArgv("sdb"),
      readSignaturesArgv("sdb1"),
      ["sgdisk", `--new=2:${(GIB + MIB) / 512}:${(2 * GIB + MIB) / 512 - 1}`, `--typecode=2:${ZFS_TYPE}`, "/dev/sdb"],
      ["udevadm", "settle"],
      lsblkArgv("sdb"),
    ]);
    expect(simulator.runner.calls.map((call) => call.options.timeoutMs).slice(3, 5)).toEqual([
      DISK_WRITE_TIMEOUT_MS,
      UDEV_SETTLE_TIMEOUT_MS,
    ]);
    expect(added).toMatchObject({ number: 2, typeGuid: ZFS_TYPE, startBytes: GIB + MIB, sizeBytes: GIB, fileSystem: null });
    expect((await port.readLayout("sdb")).partitions[0]).toEqual(before.partitions[0]);
  });

  it("counts sgdisk's sectors in a 4096-byte sector disk's own size, and takes the rest of a gap", async () => {
    const simulator = new DiskSimulator();
    simulator.addDisk("sdc", 4 * GIB, [{ sizeBytes: GIB, typeGuid: ZFS_TYPE }], { logicalSectorBytes: 4096 });
    const port = new RealDiskPreparationPort({ runner: simulator.runner });
    const added = await port.addPartition("sdc", { startBytes: GIB + MIB, sizeBytes: "rest", typeGuid: ZFS_TYPE });
    const sgdisk = simulator.runner.argvs.find((argv) => argv[0] === "sgdisk");
    expect(sgdisk).toEqual([
      "sgdisk",
      `--new=2:${(GIB + MIB) / 4096}:${(4 * GIB - MIB) / 4096 - 1}`,
      `--typecode=2:${ZFS_TYPE}`,
      "/dev/sdc",
    ]);
    expect(added).toMatchObject({ number: 2, startBytes: GIB + MIB, sizeBytes: 3 * GIB - 2 * MIB });
  });

  it("takes the lowest partition number not used", async () => {
    const simulator = new DiskSimulator();
    simulator.addDisk("sdb", 4 * GIB, [
      { sizeBytes: GIB, typeGuid: ZFS_TYPE },
      { sizeBytes: GIB, typeGuid: ZFS_TYPE },
    ]);
    const port = new RealDiskPreparationPort({ runner: simulator.runner });
    await port.addPartition("sdb", { startBytes: 2 * GIB + MIB, sizeBytes: 64 * MIB, typeGuid: ZFS_TYPE });
    expect(simulator.runner.argvs.find((argv) => argv[0] === "sgdisk")?.[1]).toMatch(/^--new=3:/);
  });

  it("fails layout-changed when the partition isn't where it was asked, with the host's view", async () => {
    const simulator = new DiskSimulator();
    simulator.addDisk("sdb", 4 * GIB, [{ sizeBytes: GIB, typeGuid: ZFS_TYPE }]);
    simulator.skewNextNewPartition(MIB);
    const failure = await new RealDiskPreparationPort({ runner: simulator.runner })
      .addPartition("sdb", { startBytes: GIB + MIB, sizeBytes: GIB, typeGuid: ZFS_TYPE })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(DiskPreparationFailed);
    expect(failure).toMatchObject({
      disk: "sdb",
      reason: "layout-changed",
      message: expect.stringContaining(`partition 2 is ${GIB} bytes at ${GIB + 2 * MIB}, not ${GIB} at ${GIB + MIB}`),
    });
  });

  it.each([
    ["a start that isn't a free space's", { startBytes: GIB + 2 * MIB, sizeBytes: GIB }],
    ["a size that isn't whole MiB", { startBytes: GIB + MIB, sizeBytes: GIB + 512 }],
    ["a size under 64 MiB", { startBytes: GIB + MIB, sizeBytes: 63 * MIB }],
    ["a size bigger than the free space", { startBytes: GIB + MIB, sizeBytes: 3 * GIB }],
  ])("only reads the disk before refusing %s", async (_, asked) => {
    const simulator = new DiskSimulator();
    simulator.addDisk("sdb", 4 * GIB, [{ sizeBytes: GIB, typeGuid: ZFS_TYPE }]);
    const port = new RealDiskPreparationPort({ runner: simulator.runner });
    await expect(port.addPartition("sdb", { ...asked, typeGuid: ZFS_TYPE })).rejects.toMatchObject({ reason: "invalid-partitions" });
    expect(simulator.runner.argvs.map((argv) => argv[0])).toEqual(["lsblk", "wipefs", "wipefs"]);
  });

  it("only reads an MBR disk before refusing to add a partition to it", async () => {
    const simulator = new DiskSimulator();
    simulator.addDisk("sdb", 4 * GIB, [{ sizeBytes: GIB, typeGuid: LINUX_DATA_TYPE }], { tableType: "dos" });
    const port = new RealDiskPreparationPort({ runner: simulator.runner });
    const layout = await port.readLayout("sdb");
    expect(layout).toMatchObject({ tableType: "dos", freeSpaces: [] });
    await expect(port.addPartition("sdb", { startBytes: GIB + MIB, sizeBytes: GIB, typeGuid: ZFS_TYPE })).rejects.toMatchObject({
      reason: "invalid-partitions",
    });
    expect(simulator.runner.argvs.map((argv) => argv[0])).not.toContain("sgdisk");
  });

  it("refuses partitions of the wrong shape, and a bad disk name, before running anything", async () => {
    const runner = new RecordingRunner();
    const port = new RealDiskPreparationPort({ runner });
    await expect(port.writePartitionTable("sdb", [])).rejects.toMatchObject({ reason: "invalid-partitions" });
    await expect(port.writePartitionTable("sdb", [{ sizeBytes: 1000, typeGuid: ZFS_TYPE }])).rejects.toMatchObject({
      reason: "invalid-partitions",
    });
    for (const disk of ["sdb1", "/dev/sdb", "../sda", "nvme0n1", "loop0"]) {
      await expect(port.readLayout(disk)).rejects.toBeInstanceOf(InvalidBlockDevice);
      await expect(port.wipe(disk)).rejects.toBeInstanceOf(InvalidBlockDevice);
      await expect(port.writePartitionTable(disk, [{ sizeBytes: "rest", typeGuid: ZFS_TYPE }])).rejects.toBeInstanceOf(InvalidBlockDevice);
    }
    expect(runner.argvs).toEqual([]);
  });

  it("only reads a used disk, or one too small for the partitions, before refusing to write", async () => {
    const simulator = new DiskSimulator();
    usedDisk(simulator, "sdb");
    simulator.addDisk("sdc", 64 * MIB);
    const port = new RealDiskPreparationPort({ runner: simulator.runner });
    await expect(port.writePartitionTable("sdb", [{ sizeBytes: "rest", typeGuid: ZFS_TYPE }])).rejects.toMatchObject({
      reason: "not-empty",
    });
    await expect(port.writePartitionTable("sdc", [{ sizeBytes: GIB, typeGuid: ZFS_TYPE }])).rejects.toMatchObject({
      reason: "invalid-partitions",
    });
    expect(simulator.runner.argvs.map((argv) => argv[0])).toEqual(["lsblk", "wipefs", "wipefs", "wipefs", "lsblk", "wipefs"]);
    expect(simulator.runner.argvs.flat()).not.toContain("--all");
  });

  it("answers not-found for a device lsblk does not know", async () => {
    const runner = new RecordingRunner().reply({ exitCode: 32, stderr: "lsblk: /dev/sdz: not a block device\n" });
    await expect(new RealDiskPreparationPort({ runner }).readLayout("sdz")).rejects.toMatchObject({
      name: "DiskPreparationFailed",
      reason: "not-found",
      message: "lsblk: /dev/sdz: not a block device",
    });
  });

  it.each([
    ["lsblk", [{ stdout: "not json" }]],
    ["wipefs", [{ stdout: readFixture("lsblk/blank.txt") }, { stdout: '{"signatures":[{"offset":"0x200"}]}' }]],
  ])("answers command-failed for %s output it cannot read", async (_, replies) => {
    const runner = new RecordingRunner();
    for (const reply of replies) runner.reply(reply);
    await expect(new RealDiskPreparationPort({ runner }).readLayout("sdb")).rejects.toMatchObject({
      name: "DiskPreparationFailed",
      disk: "sdb",
      reason: "command-failed",
    });
  });

  it("finds a whole disk's usb by-id link without running anything, and refuses a bad name first", async () => {
    const runner = new RecordingRunner();
    const port = new RealDiskPreparationPort({ runner, blockDevices: { devRoot: "/nonexistent/dev" } });
    await expect(port.wholeDiskRef("sdb")).rejects.toMatchObject({ name: "DiskPreparationFailed", disk: "sdb", reason: "not-found" });
    await expect(port.wholeDiskRef("../sda")).rejects.toBeInstanceOf(InvalidBlockDevice);
    expect(runner.argvs).toEqual([]);
  });

  it("takes a loop device's name only when built for the loop-device tests", async () => {
    const simulator = new DiskSimulator();
    simulator.addDisk("loop0", 64 * MIB, [{ sizeBytes: 32 * MIB, typeGuid: LINUX_DATA_TYPE, fileSystem: "ext4" }]);
    await expect(new RealDiskPreparationPort({ runner: simulator.runner }).readLayout("loop0")).rejects.toBeInstanceOf(InvalidBlockDevice);
    expect(simulator.runner.argvs).toEqual([]);
    const layout = await new RealDiskPreparationPort({ runner: simulator.runner, allowLoopDevicesForTests: true }).readLayout("loop0");
    expect(layout.partitions.map((partition) => partition.number)).toEqual([1]);
    expect(simulator.runner.argvs).toEqual([lsblkArgv("loop0"), readSignaturesArgv("loop0"), readSignaturesArgv("loop0p1")]);
  });

  it("runs every command as a plain argv of a known tool, never forced and never recursive", async () => {
    const simulator = new DiskSimulator();
    usedDisk(simulator, "sdb");
    simulator.addDisk("sdc", 4 * GIB);
    const disks = new RealDiskPreparationPort({ runner: simulator.runner });
    await disks.readLayout("sdb");
    await disks.wipe("sdb");
    await disks.writePartitionTable("sdb", [{ sizeBytes: GIB, typeGuid: ZFS_TYPE }]);
    await disks.writePartitionTable("sdc", [{ sizeBytes: GIB, typeGuid: ZFS_TYPE }]);
    await disks.addPartition("sdc", { startBytes: GIB + MIB, sizeBytes: "rest", typeGuid: ZFS_TYPE });
    const labels = new RecordingRunner();
    await new ZfsFileSystem({ runner: labels }).clearLabels("/dev/disk/by-partuuid/7d1f3c2a-9e84-4b16-b0a5-63e2c8f4d917");
    const pools = new RecordingRunner();
    const zfs = new ZfsFileSystem({ runner: pools });
    await zfs.createPool({ name: "vault", layout: "single", devices: ["/dev/disk/by-id/usb-WD_Elements_1234-0:0"] }).catch(() => undefined);
    await zfs.destroyPool("vault");
    await zfs.attachMirrorDevice("vault", "31", "/dev/disk/by-id/usb-WD_Elements_1234-0:0").catch(() => undefined);
    await zfs.replaceMirrorDevice("vault", "31", "/dev/disk/by-id/usb-WD_Elements_1234-0:0").catch(() => undefined);
    // `zpool labelclear` needs -f to clear a label at all; a pool is never created, destroyed, attached to or replaced in with it.
    for (const argv of pools.argvs) expect(argv).not.toContain("-f");

    const calls = [...simulator.runner.calls, ...labels.calls];
    expect(new Set(calls.map((call) => call.argv[0]))).toEqual(new Set(["lsblk", "wipefs", "sgdisk", "udevadm", "zpool"]));
    for (const { argv, options } of calls) {
      expect(argv.every((element) => typeof element === "string")).toBe(true);
      expect(argv).not.toContain("--force");
      expect(argv).not.toContain("-R");
      expect(options.env).toBeUndefined();
    }
  });
});

const createArgv = (name: string, ref: string) => [
  "zpool",
  "create",
  "-o",
  "ashift=12",
  "-O",
  "compression=lz4",
  "-O",
  "atime=off",
  name,
  ref,
];
const statusOf = (name: string) => ({ stdout: readFixture(`zpool-status/${name}.txt`) });
const guidStatusOf = (name: string) => ({ stdout: readFixture(`zpool-status/${name}.g.txt`) });
const failed = (fixture: string) => ({ exitCode: 1, stderr: readFixture(`zfs/${fixture}`) });

const GET_PROPERTIES = [
  "zfs",
  "get",
  "-Hp",
  "-o",
  "name,property,value,source",
  "type,compression,readonly,quota,reservation,mountpoint,atime",
];
const typeArgv = (name: string) => ["zfs", "get", "-Hp", "-o", "value", "type", name];

/** Whether an option of the argv (a `-xyz` bundle) holds one of the flags. */
function forbidden(argv: readonly string[] | undefined, flags: readonly string[]): boolean {
  return (argv ?? []).slice(2).some((argument) => /^-[A-Za-z]+$/.test(argument) && flags.some((flag) => argument.includes(flag)));
}

function fileSystemSetup(stdout = "") {
  const runner = new RecordingRunner().reply({ stdout });
  return { runner, port: new ZfsFileSystem({ runner }) };
}

function setup(stdout = "") {
  const runner = new RecordingRunner().reply({ stdout });
  return { runner, port: new RealZfsPort({ runner }) };
}
