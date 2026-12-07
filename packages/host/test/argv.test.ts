import { describe, expect, it } from "vitest";
import { SmbOperationFailed, ZfsOperationFailed } from "../src/errors.ts";
import { RealSmbPort, mountArgv } from "../src/real/smb.ts";
import { RealRsyncPort, rsyncArgv } from "../src/real/rsync.ts";
import { RealZfsPort } from "../src/real/zfs.ts";
import { fixtureAsTempFile, readFixture } from "./support/fixture.ts";
import { RecordingRunner } from "./support/recordingRunner.ts";

const PASSWORD = "p4ss w0rd; $(rm -rf /)";

describe("rsync argv", () => {
  const request = { source: "/mnt/share", destination: "/tank/data", mirror: true, excludes: ["*.tmp", "Thumbs.db"], dryRun: true };

  it("is archive, partial, exact stats, progress and itemized output, with no -h", () => {
    expect(rsyncArgv(request)).toEqual([
      "rsync",
      "-a",
      "--partial",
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

describe("ZFS argv", () => {
  it("lists pools and datasets", async () => {
    const { runner, port } = setup(readFixture("zpool/import-none.txt"));
    await port.listImportablePools();
    await new RealZfsPort({ runner, deviceDirectories: ["/tmp/pools"] }).listImportablePools();
    expect(runner.argvs).toEqual([
      ["zpool", "import"],
      ["zpool", "import", "-d", "/tmp/pools"],
    ]);
  });

  it("lists imported pools with zpool list and one zpool status of them all", async () => {
    const list = readFixture("zpool/list-hp.txt");
    const runner = new RecordingRunner().reply({ stdout: list }).reply({ stdout: "" });
    // A pool missing from the status, such as one exported in between, gets no devices.
    expect((await new RealZfsPort({ runner }).listImportedPools()).map((pool) => pool.devices)).toEqual([[], []]);
    expect(runner.argvs).toEqual([
      ["zpool", "list", "-Hp", "-o", "name,guid,size,allocated,free,health"],
      ["zpool", "status", "-P", "-L"],
    ]);
  });

  it("runs no zpool status when no pool is imported", async () => {
    const runner = new RecordingRunner().reply({ stdout: "" });
    expect(await new RealZfsPort({ runner }).listImportedPools()).toEqual([]);
    expect(runner.argvs).toEqual([["zpool", "list", "-Hp", "-o", "name,guid,size,allocated,free,health"]]);
  });

  it("imports by GUID and forces only when asked", async () => {
    const { runner, port } = setup();
    await port.importPool("123");
    await port.importPool("123", { force: true });
    expect(runner.argvs).toEqual([
      ["zpool", "import", "123"],
      ["zpool", "import", "-f", "123"],
    ]);
  });

  it("raises PoolInUseElsewhere with ZFS's message", async () => {
    const runner = new RecordingRunner().reply({ exitCode: 1, stderr: readFixture("zfs/stderr-in-use-elsewhere.txt") });
    const failure = await new RealZfsPort({ runner }).importPool("123").catch((error: unknown) => error);
    expect(failure).toMatchObject({ name: "PoolInUseElsewhere", reason: "in-use-elsewhere" });
    expect((failure instanceof Error ? failure : new Error("not an Error")).message).toContain("previously in use from another system");
  });

  it("snapshots recursively with the label as a user property", async () => {
    const { runner, port } = setup();
    await port.createSnapshot("tank", "notlost-manual-1", { label: "a=b c" });
    await port.createSnapshot("tank", "notlost-auto-1");
    expect(runner.argvs).toEqual([
      ["zfs", "snapshot", "-r", "-o", "notlost:label=a=b c", "tank@notlost-manual-1"],
      ["zfs", "snapshot", "-r", "tank@notlost-auto-1"],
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

  it("destroys one snapshot per command with -r, never -R, and a dry run uses -nvp", async () => {
    const plan = readFixture("zfs/destroy-nvp.txt");
    const runner = new RecordingRunner()
      .reply({ stdout: plan })
      .reply({ stdout: plan })
      .reply({ stdout: readFixture("zfs/destroy-nvp-combined.txt") });
    const port = new RealZfsPort({ runner });
    const dryRun = await port.destroySnapshots("tank", ["a", "b"], { dryRun: true });
    const destroyed = await port.destroySnapshots("tank", ["a", "b"], { dryRun: false });
    expect(dryRun.results[0]).toMatchObject({ ok: true, reclaimBytes: 12288 });
    expect(dryRun.totalReclaimBytes).toBe(53248);
    expect(destroyed.totalReclaimBytes).toBeNull();
    expect(runner.argvs).toEqual([
      ["zfs", "destroy", "-nvp", "-r", "tank@a"],
      ["zfs", "destroy", "-nvp", "-r", "tank@b"],
      ["zfs", "destroy", "-nvp", "-r", "tank@a,b"],
      ["zfs", "destroy", "-r", "tank@a"],
      ["zfs", "destroy", "-r", "tank@b"],
    ]);
    expect(runner.argvs.flat()).not.toContain("-R");
  });

  it("totals a dry run over only the names whose own dry run passed", async () => {
    const runner = new RecordingRunner()
      .reply({ exitCode: 1, stderr: readFixture("zfs/stderr-dependent-clones.txt") })
      .reply({ stdout: readFixture("zfs/destroy-nvp.txt") })
      .reply({ stdout: readFixture("zfs/destroy-nvp.txt") })
      .reply({ stdout: readFixture("zfs/destroy-nvp-combined.txt") });
    const { results, totalReclaimBytes } = await new RealZfsPort({ runner }).destroySnapshots("tank", ["a", "b", "c"], {
      dryRun: true,
    });
    expect(results.map((result) => result.ok)).toEqual([false, true, true]);
    expect(totalReclaimBytes).toBe(53248);
    expect(runner.argvs.at(-1)).toEqual(["zfs", "destroy", "-nvp", "-r", "tank@b,c"]);
  });

  it("runs no combined dry run when no name passed", async () => {
    const runner = new RecordingRunner().reply({ exitCode: 1, stderr: readFixture("zfs/stderr-not-found.txt") });
    const outcome = await new RealZfsPort({ runner }).destroySnapshots("tank", ["a"], { dryRun: true });
    expect(outcome).toMatchObject({ results: [{ ok: false }], totalReclaimBytes: null });
    expect(runner.argvs).toHaveLength(1);
  });

  it("reports a failed destroy per snapshot with ZFS's message", async () => {
    const runner = new RecordingRunner().reply({ exitCode: 1, stderr: readFixture("zfs/stderr-dependent-clones.txt") }).reply({});
    const { results } = await new RealZfsPort({ runner }).destroySnapshots("tank", ["a", "b"], { dryRun: false });
    expect(results).toEqual([
      expect.objectContaining({ name: "a", ok: false, reason: "dependent-clones", message: expect.stringContaining("tank/clone") }),
      expect.objectContaining({ name: "b", ok: true, message: null }),
    ]);
  });

  it("holds and releases recursively with the notlost tag, and lists holds of every tag", async () => {
    const runner = new RecordingRunner()
      .reply({})
      .reply({})
      .reply({ stdout: readFixture("zfs/holds.txt") });
    const port = new RealZfsPort({ runner });
    await port.hold("tank", "a");
    await port.release("tank", "a");
    const holds = await port.listHolds("tank", "a");
    expect(runner.argvs).toEqual([
      ["zfs", "hold", "-r", "notlost", "tank@a"],
      ["zfs", "release", "-r", "notlost", "tank@a"],
      ["zfs", "holds", "-H", "-r", "tank@a"],
    ]);
    expect(holds.map((hold) => hold.tag)).toContain("someone-else");
  });

  it("lists datasets, mounts and exports by name", async () => {
    const { runner, port } = setup(readFixture("zfs/list-datasets.txt"));
    await port.listDatasets("tank");
    await port.mountDataset("tank/data");
    await port.unmountDataset("tank/data");
    await port.exportPool("tank");
    expect(runner.argvs).toEqual([
      ["zfs", "list", "-Hp", "-r", "-t", "filesystem", "-o", "name,mounted,mountpoint,canmount,encryption", "tank"],
      ["zfs", "mount", "tank/data"],
      ["zfs", "unmount", "tank/data"],
      ["zpool", "export", "tank"],
    ]);
  });

  it("turns other failures into ZfsOperationFailed with a reason", async () => {
    const runner = new RecordingRunner().reply({ exitCode: 1, stderr: readFixture("zfs/stderr-busy.txt") });
    await expect(new RealZfsPort({ runner }).exportPool("tank")).rejects.toMatchObject({ reason: "busy" });
    await expect(
      new RealZfsPort({ runner: new RecordingRunner().reply({ exitCode: 1, stderr: "x" }) }).exportPool("tank"),
    ).rejects.toBeInstanceOf(ZfsOperationFailed);
  });
});

function setup(stdout = "") {
  const runner = new RecordingRunner().reply({ stdout });
  return { runner, port: new RealZfsPort({ runner }) };
}
