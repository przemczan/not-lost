import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { installedHost, notlost } from "./commands.ts";
import { install, installScript, makeBundle, run, sourced, stubCommands, temporaryDirectory } from "./support.ts";

const kept = ["etc/notlost/config.env", "etc/notlost/credentials/master.key", "var/lib/notlost/backups", "usr/lib/sysusers.d/notlost.conf"];
const removed = [
  "opt/notlost",
  "usr/local/bin/notlost",
  ...["notlost.service", "notlost-helper.socket", "notlost-helper.service", "notlost-backup.service", "notlost-backup.timer"].map(
    (unit) => `etc/systemd/system/${unit}`,
  ),
];

function installed(): string {
  const destdir = temporaryDirectory();
  const result = install(makeBundle("0.1.0"), destdir);
  if (result.status !== 0) throw new Error(result.stderr);
  return destdir;
}

/** Every path under the folder, to tell that nothing changed. */
function tree(folder: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: "utf8" }).toSorted();
}

const uninstall = (destdir: string, args: readonly string[], env: NodeJS.ProcessEnv = {}) =>
  run("bash", [join(destdir, "opt/notlost/0.1.0/installer/install.sh"), "--uninstall", ...args], { env: { DESTDIR: destdir, ...env } });

describe("install.sh --uninstall", () => {
  it("removes the release, the units and the command, and keeps config, key, data and the sysusers file", () => {
    const destdir = installed();
    const key = readFileSync(join(destdir, "etc/notlost/credentials/master.key"));
    const ran = uninstall(destdir, []);
    expect(ran.stderr).toBe("");
    expect(ran.status).toBe(0);
    for (const path of removed) expect(existsSync(join(destdir, path)), path).toBe(false);
    for (const path of kept) expect(existsSync(join(destdir, path)), path).toBe(true);
    expect(readFileSync(join(destdir, "etc/notlost/credentials/master.key"))).toEqual(key);
  });

  it("stops and disables the units, then reloads systemd", () => {
    const destdir = installed();
    const calls = join(temporaryDirectory(), "calls");
    const stubs = stubCommands({ systemctl: `echo "$*" >>'${calls}'` });
    const ran = uninstall(destdir, [], { DESTDIR_SYSTEMD: "1", PATH: `${stubs}:${process.env["PATH"]}` });
    expect(ran.status).toBe(0);
    expect(readFileSync(calls, "utf8").split("\n").filter(Boolean)).toEqual([
      "disable --now notlost.service notlost-backup.timer notlost-helper.socket",
      "stop notlost-helper.service notlost-backup.service",
      "daemon-reload",
    ]);
  });

  it("--purge without a terminal refuses and changes nothing", () => {
    const destdir = installed();
    const before = tree(destdir);
    const ran = uninstall(destdir, ["--purge"], {});
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain("needs you to type a confirmation on a terminal");
    expect(tree(destdir)).toEqual(before);
  });

  it("--purge with the wrong words changes nothing", () => {
    const destdir = installed();
    const before = tree(destdir);
    const ran = sourced(installScript, "has_terminal() { return 0; }; main --uninstall --purge", {
      env: { DESTDIR: destdir },
      input: "yes\n",
    });
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain('was not "purge notlost"');
    expect(tree(destdir)).toEqual(before);
  });

  it('--purge removes config, key, data and the sysusers file after "purge notlost" is typed', () => {
    const destdir = installed();
    const ran = sourced(installScript, "has_terminal() { return 0; }; main --uninstall --purge", {
      env: { DESTDIR: destdir },
      input: "purge notlost\n",
    });
    expect(ran.status).toBe(0);
    for (const path of [...removed, ...kept, "etc/notlost", "var/lib/notlost"]) expect(existsSync(join(destdir, path)), path).toBe(false);
  });

  it("refuses --purge without --uninstall", () => {
    const ran = run("bash", [installScript, "--purge"], { env: { DESTDIR: temporaryDirectory() } });
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain("--purge goes with --uninstall only");
  });
});

describe("notlost uninstall", () => {
  it("runs the release's install.sh --uninstall from a copy, and keeps config and data", () => {
    const host = installedHost();
    const ran = notlost(host, "uninstall");
    expect(ran.status).toBe(0);
    for (const path of removed) expect(existsSync(join(host.root, path)), path).toBe(false);
    for (const path of kept) expect(existsSync(join(host.root, path)), path).toBe(true);
  });

  it("--purge without a terminal refuses and changes nothing", () => {
    const host = installedHost();
    const before = tree(host.root);
    const ran = notlost(host, "uninstall --purge");
    expect(ran.status).toBe(1);
    expect(tree(host.root)).toEqual(before);
  });
});
