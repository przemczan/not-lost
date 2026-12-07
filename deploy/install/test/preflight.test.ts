import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { installScript, sourced, temporaryDirectory } from "./support.ts";

function osRelease(id: string, versionId: string, prettyName = `${id} ${versionId}`): string {
  const file = join(temporaryDirectory(), "os-release");
  writeFileSync(file, `ID=${id}\nVERSION_ID="${versionId}"\nPRETTY_NAME="${prettyName}"\n`);
  return file;
}

const check = (snippet: string) => sourced(installScript, snippet);

describe("check_distribution", () => {
  it.each([
    ["Debian 12", "debian", "12"],
    ["Debian 13", "debian", "13"],
    ["Ubuntu 24.04", "ubuntu", "24.04"],
    ["Ubuntu 26.04", "ubuntu", "26.04"],
    ["Proxmox VE 8 (Debian 12)", "debian", "12"],
  ])("accepts %s", (_name, id, versionId) => {
    expect(check(`check_distribution '${osRelease(id, versionId)}'`).status).toBe(0);
  });

  it.each([
    ["Debian 11", "debian", "11"],
    ["Ubuntu 22.04", "ubuntu", "22.04"],
    ["Fedora 41", "fedora", "41"],
  ])("refuses %s", (_name, id, versionId) => {
    const result = check(`check_distribution '${osRelease(id, versionId)}'`);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/not supported|too old/);
  });

  it("refuses a missing os-release", () => {
    expect(check("check_distribution /nonexistent").status).toBe(1);
  });
});

describe("check_systemd_version", () => {
  it("accepts 252 and newer", () => {
    expect(check("check_systemd_version 'systemd 252 (252.30-1~deb12u2)'").status).toBe(0);
    expect(check("check_systemd_version 'systemd 256 (256.5-1)'").status).toBe(0);
  });

  it("refuses an older systemd and an unreadable answer", () => {
    expect(check("check_systemd_version 'systemd 249 (249.11)'").stderr).toContain("too old");
    expect(check("check_systemd_version 'garbage'").status).toBe(1);
  });
});

describe("check_libc", () => {
  it("accepts glibc and refuses anything else", () => {
    expect(check("check_libc 'glibc 2.36'").status).toBe(0);
    expect(check("check_libc ''").stderr).toContain("glibc");
  });
});

describe("check_arch", () => {
  it.each([
    ["x86_64", "x64"],
    ["aarch64", "arm64"],
  ])("accepts %s for a %s tarball", (machine, arch) => {
    expect(check(`check_arch ${machine} ${arch}`).status).toBe(0);
  });

  it("refuses the other architecture's tarball and unsupported machines", () => {
    expect(check("check_arch x86_64 arm64").stderr).toContain("linux-x64");
    expect(check("check_arch riscv64 x64").stderr).toContain("riscv64");
  });
});

describe("check_root", () => {
  it("accepts uid 0 only", () => {
    expect(check("check_root 0").status).toBe(0);
    expect(check("check_root 1000").stderr).toContain("root");
  });
});

describe("check_node", () => {
  it("says Node must be installed when there is none", () => {
    expect(check("check_node '' && echo usable || echo install").stdout).toBe("install\n");
  });

  it("accepts Node 24.11 and newer", () => {
    expect(check("check_node v24.11.0").status).toBe(0);
    expect(check("check_node v24.13.2").status).toBe(0);
  });

  it("refuses another major and an older 24", () => {
    expect(check("check_node v22.12.0").stderr).toContain("won't replace another major");
    expect(check("check_node v26.0.0").status).toBe(1);
    expect(check("check_node v24.10.0").stderr).toContain("24.11");
  });
});
