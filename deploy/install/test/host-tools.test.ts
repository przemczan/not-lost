import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { deployDirectory, run, stubCommands } from "./support.ts";

const hostTools = join(deployDirectory, "lib/host-tools.sh");
const BASE_PATH = "/usr/bin:/bin";

function check(snippet: string, stubs: Record<string, string>) {
  const folder = stubCommands(stubs);
  return run("bash", ["-c", `source "${hostTools}"; ${snippet}`], { env: { PATH: `${folder}:${BASE_PATH}` } });
}

describe("check_zfs", () => {
  it("is ok for OpenZFS 2.2", () => {
    const result = check("check_zfs", { zfs: "printf 'zfs-2.2.2-0ubuntu9\\nzfs-kmod-2.2.2\\n'" });
    expect(result.stdout).toBe("ok zfs 2.2.2\n");
    expect(result.status).toBe(0);
  });

  it("is ok for exactly 2.1", () => {
    expect(check("check_zfs", { zfs: "echo zfs-2.1.0" }).stdout).toMatch(/^ok zfs 2\.1\.0/);
  });

  it("is old for OpenZFS 2.0", () => {
    const result = check("check_zfs", { zfs: "printf 'zfs-2.0.7\\nzfs-kmod-2.0.7\\n'" });
    expect(result.stdout).toMatch(/^old zfs 2\.0\.7 /);
    expect(result.status).toBe(1);
  });

  it("is missing without zfs", () => {
    const result = check("PATH=/nonexistent; check_zfs", {});
    expect(result.stdout).toMatch(/^missing zfs /);
    expect(result.status).toBe(1);
  });
});

describe("check_rsync, check_mount_cifs, check_hdparm and check_smartctl", () => {
  it("are ok when installed", () => {
    expect(check("check_rsync", { rsync: "echo 'rsync  version 3.2.7  protocol version 31'" }).stdout).toBe(
      "ok rsync rsync  version 3.2.7  protocol version 31\n",
    );
    expect(check("check_mount_cifs", { "mount.cifs": "true" }).stdout).toMatch(/^ok mount\.cifs \//);
    expect(check("check_hdparm", { hdparm: "true" }).stdout).toMatch(/^ok hdparm \//);
    expect(check("check_smartctl", { smartctl: "true" }).stdout).toMatch(/^ok smartctl \//);
  });

  it("are missing when not", () => {
    expect(check("PATH=/nonexistent; check_rsync", {}).stdout).toMatch(/^missing rsync /);
    expect(check("PATH=/nonexistent; check_mount_cifs", {}).stdout).toMatch(/^missing mount\.cifs /);
    expect(check("PATH=/nonexistent; check_hdparm", {}).stdout).toMatch(/^missing hdparm /);
    expect(check("PATH=/nonexistent; check_smartctl", {}).stdout).toMatch(/^missing smartctl .*smartmontools/);
  });
});

describe("check_host_tools", () => {
  it("prints one line per tool and fails when one is not ok", () => {
    const result = check("check_host_tools", {
      zfs: "echo zfs-2.0.7",
      rsync: "echo rsync",
      "mount.cifs": "true",
      hdparm: "true",
      smartctl: "true",
    });
    expect(
      result.stdout
        .trim()
        .split("\n")
        .map((line) => line.split(" ")[0]),
    ).toEqual(["old", "ok", "ok", "ok", "ok"]);
    expect(result.status).toBe(1);
  });

  it("never installs ZFS", () => {
    const installer = run("grep", ["-nE", "(apt-get|apt) +install[^|]*zfs", join(deployDirectory, "install.sh")]);
    expect(installer.status).toBe(1);
  });
});
