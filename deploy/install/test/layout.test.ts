import { chmodSync, existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadSecretKey } from "../../../packages/core/src/secrets/secrets.ts";
import { install, installScript, makeBundle, readRepoFile, scriptLayout, sourced, temporaryDirectory } from "./support.ts";

/** The rows of deployment-spec.md's "Paths, owners and modes" table: path, owner, mode. */
function specLayout(version: string): string[] {
  const section = readRepoFile("docs/platform/deployment-spec.md").split("## Paths, owners and modes")[1]?.split("\n## ")[0] ?? "";
  return section
    .split("\n")
    .filter((line) => line.startsWith("| `/"))
    .map((line) => line.split("|").map((cell) => cell.trim().replaceAll("`", "")))
    .map(([, path = "", owner = "", mode = ""]) => `${path.replace("<version>", version)} ${owner} ${mode === "symlink" ? "-" : mode}`);
}

function modeOf(path: string): string {
  return (lstatSync(path).mode & 0o777).toString(8);
}

describe("a DESTDIR install", () => {
  const destdir = temporaryDirectory();
  const bundle = makeBundle("0.1.0");
  const first = install(bundle, destdir);

  it("succeeds", () => {
    expect(first.status).toBe(0);
  });

  it("lays out every path in layout_rows with its mode", () => {
    const rows = scriptLayout("0.1.0");
    const present = rows.filter((row) => lstatSync(join(destdir, row.path), { throwIfNoEntry: false }) !== undefined);
    // Only the database, which appears with the first start, may be missing.
    expect(rows.filter((row) => !present.includes(row)).map((row) => row.path)).toEqual(["/var/lib/notlost/notlost.db"]);
    const files = present.filter((row) => row.kind !== "l");
    expect(files.map((row) => `${row.path} ${modeOf(join(destdir, row.path))}`)).toEqual(files.map((row) => `${row.path} ${row.mode}`));
    expect(present.filter((row) => row.kind === "l").map((row) => lstatSync(join(destdir, row.path)).isSymbolicLink())).toEqual([true]);
  });

  it("matches deployment-spec.md's table", () => {
    const rows = scriptLayout("0.1.0").map((row) => `${row.path} ${row.owner} ${row.mode}`);
    // The table lists the database, which appears with the first start, as the script does.
    expect(specLayout("0.1.0").toSorted()).toEqual(rows.toSorted());
  });

  it("unpacks the release with its installer, and points current at it", () => {
    const release = join(destdir, "opt/notlost/0.1.0");
    expect(readdirSync(release).toSorted()).toEqual(["helper", "installer", "release-signing-keys", "server"]);
    expect(readdirSync(join(release, "installer")).toSorted()).toEqual(["ARCH", "VERSION", "bootstrap-install.sh", "deploy", "install.sh"]);
    expect(readlinkSync(join(destdir, "opt/notlost/current"))).toBe("0.1.0");
  });

  it("writes config.env with the listen address", () => {
    expect(readFileSync(join(destdir, "etc/notlost/config.env"), "utf8")).toMatch(
      /NOTLOST_HOST=192\.168\.1\.10\nNOTLOST_PORT=8480\nNOTLOST_LOG_LEVEL=info\nNOTLOST_PROTECTED_POOLS=\n$/,
    );
  });

  it("makes a master key that loadSecretKey accepts", () => {
    expect(() => loadSecretKey(join(destdir, "etc/notlost/credentials/master.key"), { requireRootOwned: false })).not.toThrow();
  });

  it("keeps config.env and master.key byte for byte on a second install", () => {
    const files = ["etc/notlost/config.env", "etc/notlost/credentials/master.key"].map((path) => join(destdir, path));
    const before = files.map((file) => readFileSync(file));
    const second = install(bundle, destdir, ["--yes", "--listen", "10.0.0.5"]);
    expect(second.status).toBe(0);
    expect(files.map((file) => readFileSync(file))).toEqual(before);
  });

  it("refuses a bad --listen address", () => {
    const result = install(makeBundle("0.1.2"), temporaryDirectory(), ["--yes", "--listen", "not-an-address"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("not an IP address");
  });
});

describe("layout_rows and the audit", () => {
  it("fails the audit on a wrong mode", () => {
    const destdir = temporaryDirectory();
    const bundle = makeBundle("0.1.0");
    expect(install(bundle, destdir).status).toBe(0);
    chmodSync(join(destdir, "etc/notlost/credentials/master.key"), 0o644);
    const audit = sourced(installScript, `DESTDIR='${destdir}' BUNDLE='${bundle}' VERSION=0.1.0; audit_layout`);
    expect(audit.status).toBe(1);
    expect(audit.stderr).toContain("master.key has mode 644, not 600");
  });
});

describe("the layout the helper and web unit need", () => {
  it("keeps the credentials out of the web user's reach and the config readable to it", () => {
    const rows = new Map(scriptLayout("0.1.0").map((row) => [row.path, row]));
    expect(rows.get("/etc/notlost/credentials")).toMatchObject({ owner: "root:root", mode: "700" });
    expect(rows.get("/etc/notlost/config.env")).toMatchObject({ owner: "root:notlost", mode: "640" });
    expect(rows.get("/var/lib/notlost/backups")).toMatchObject({ owner: "notlost:notlost", mode: "700" });
  });
});

/** Stubs for systemctl and curl, run through DESTDIR_SYSTEMD: curl answers 200 only for `healthy`. */
function environment(destdir: string, healthy: string, calls: string): NodeJS.ProcessEnv {
  return {
    PATH: `${stubFolder(destdir, calls)}:${process.env["PATH"]}`,
    DESTDIR_SYSTEMD: "1",
    NOTLOST_HEALTH_TIMEOUT: "0",
    HEALTHY_VERSION: healthy,
  };
}

function stubFolder(destdir: string, calls: string): string {
  const folder = temporaryDirectory();
  const backups = join(destdir, "var/lib/notlost/backups");
  // A restart of the web unit runs the migrations, which write the pre-migration backup.
  writeFileSync(
    join(folder, "systemctl"),
    `#!/bin/bash
echo "$*" >>'${calls}'
case "$1 $2" in
"is-active --quiet") exit 0 ;;
"restart notlost.service")
  mkdir -p '${backups}'
  [[ "$(readlink '${destdir}/opt/notlost/current')" == "\${HEALTHY_VERSION}" ]] || echo "backup before $(readlink '${destdir}/opt/notlost/current')" >'${backups}/pre-migration-20260102T030405Z.sqlite' ;;
esac
exit 0
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(folder, "curl"),
    `#!/bin/bash
[[ "$(readlink '${destdir}/opt/notlost/current')" == "\${HEALTHY_VERSION}" ]] && printf 200 || printf 503
`,
    { mode: 0o755 },
  );
  return folder;
}

function releases(destdir: string): string[] {
  return readdirSync(join(destdir, "opt/notlost"))
    .filter((name) => /^\d/.test(name))
    .toSorted();
}

const current = (destdir: string) => readlinkSync(join(destdir, "opt/notlost/current"));
const database = (destdir: string) => join(destdir, "var/lib/notlost/notlost.db");

describe("releases, the start check and rollback", () => {
  it("keeps the release in use and the one before it, prunes older ones and moves current", () => {
    const destdir = temporaryDirectory();
    const calls = join(temporaryDirectory(), "calls");
    for (const version of ["0.1.0", "0.2.0", "0.3.0"]) {
      const result = install(makeBundle(version), destdir, ["--yes", "--listen", "10.0.0.5"], environment(destdir, version, calls));
      expect(result.status).toBe(0);
    }
    expect(releases(destdir)).toEqual(["0.2.0", "0.3.0"]);
    expect(current(destdir)).toBe("0.3.0");
    expect(install(makeBundle("0.3.0"), destdir, ["--yes"], environment(destdir, "0.3.0", calls)).status).toBe(0);
    expect(releases(destdir)).toEqual(["0.2.0", "0.3.0"]);
  });

  it("enables the units, restarts the helper and the web process and starts the timer", () => {
    const destdir = temporaryDirectory();
    const calls = join(temporaryDirectory(), "calls");
    install(makeBundle("0.1.0"), destdir, ["--yes", "--listen", "10.0.0.5"], environment(destdir, "0.1.0", calls));
    const log = readFileSync(calls, "utf8").split("\n");
    expect(log).toEqual(
      expect.arrayContaining([
        "daemon-reload",
        "enable notlost-helper.socket notlost.service notlost-backup.timer",
        "restart notlost-helper.service",
        "restart notlost.service",
        "start notlost-backup.timer",
      ]),
    );
  });

  it("rolls back a failed upgrade: restores the newest pre-migration backup after the marker, switches current back, exits non-zero", () => {
    const destdir = temporaryDirectory();
    const calls = join(temporaryDirectory(), "calls");
    expect(install(makeBundle("1.0.0"), destdir, ["--yes", "--listen", "10.0.0.5"], environment(destdir, "1.0.0", calls)).status).toBe(0);
    const backups = join(destdir, "var/lib/notlost/backups");
    writeFileSync(database(destdir), "database of 1.0.0");
    writeFileSync(`${database(destdir)}-wal`, "wal");
    writeFileSync(`${database(destdir)}-shm`, "shm");
    // An older backup, from before this upgrade started: never restored.
    writeFileSync(join(backups, "pre-migration-20250101T000000Z.sqlite"), "from an earlier upgrade");
    utimesSync(join(backups, "pre-migration-20250101T000000Z.sqlite"), new Date("2025-01-01"), new Date("2025-01-01"));

    const result = install(makeBundle("2.0.0"), destdir, ["--yes"], environment(destdir, "1.0.0", calls));

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("journalctl -u notlost");
    expect(current(destdir)).toBe("1.0.0");
    expect(readFileSync(database(destdir), "utf8")).toBe("backup before 2.0.0\n");
    expect(existsSync(`${database(destdir)}-wal`)).toBe(false);
    expect(existsSync(`${database(destdir)}-shm`)).toBe(false);
    const log = readFileSync(calls, "utf8");
    expect(log).toContain("stop notlost.service");
    expect(releases(destdir)).toEqual(["1.0.0", "2.0.0"]);
  });

  it("leaves the database alone when the failed start ran no migration", () => {
    const destdir = temporaryDirectory();
    const calls = join(temporaryDirectory(), "calls");
    install(makeBundle("1.0.0"), destdir, ["--yes", "--listen", "10.0.0.5"], environment(destdir, "1.0.0", calls));
    writeFileSync(database(destdir), "database of 1.0.0");
    // A stub that fails the start without writing a backup.
    const env = environment(destdir, "1.0.0", calls);
    writeFileSync(join(env["PATH"]!.split(":")[0]!, "systemctl"), '#!/bin/bash\n[[ "$1" == is-active ]] && exit 0\nexit 0\n', {
      mode: 0o755,
    });
    const result = install(makeBundle("2.0.0"), destdir, ["--yes"], env);
    expect(result.status).toBe(1);
    expect(current(destdir)).toBe("1.0.0");
    expect(readFileSync(database(destdir), "utf8")).toBe("database of 1.0.0");
  });

  it("fails a first install that does not start, with the journalctl hint and no rollback", () => {
    const destdir = temporaryDirectory();
    const calls = join(temporaryDirectory(), "calls");
    const result = install(makeBundle("1.0.0"), destdir, ["--yes", "--listen", "10.0.0.5"], environment(destdir, "none", calls));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("journalctl -u notlost");
    expect(readFileSync(calls, "utf8")).not.toContain("stop notlost.service");
  });

  it("--rollback goes back to the previous release and restores the pre-migration backup", () => {
    const destdir = temporaryDirectory();
    const calls = join(temporaryDirectory(), "calls");
    install(makeBundle("1.0.0"), destdir, ["--yes", "--listen", "10.0.0.5"], environment(destdir, "1.0.0", calls));
    // 2.0.0 starts fine, and its migration left a backup.
    install(makeBundle("2.0.0"), destdir, ["--yes"], environment(destdir, "2.0.0", calls));
    writeFileSync(join(destdir, "var/lib/notlost/backups/pre-migration-20260102T030405Z.sqlite"), "database of 1.0.0");
    writeFileSync(database(destdir), "database of 2.0.0");

    const installed = join(destdir, "opt/notlost/2.0.0/installer/install.sh");
    const result = install(join(installed, ".."), destdir, ["--rollback"], environment(destdir, "1.0.0", calls));

    expect(result.status).toBe(0);
    expect(current(destdir)).toBe("1.0.0");
    expect(readFileSync(database(destdir), "utf8")).toBe("database of 1.0.0");
  });

  it("--rollback after an automatic rollback refuses instead of going forward to the release that failed", () => {
    const destdir = temporaryDirectory();
    const calls = join(temporaryDirectory(), "calls");
    install(makeBundle("1.0.0"), destdir, ["--yes", "--listen", "10.0.0.5"], environment(destdir, "1.0.0", calls));
    expect(install(makeBundle("2.0.0"), destdir, ["--yes"], environment(destdir, "1.0.0", calls)).status).toBe(1);
    expect(releases(destdir)).toEqual(["1.0.0", "2.0.0"]);

    const result = install(join(destdir, "opt/notlost/1.0.0/installer"), destdir, ["--rollback"], environment(destdir, "1.0.0", calls));

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("no previous release");
    expect(current(destdir)).toBe("1.0.0");
  });

  it("--rollback goes back to the release the upgrade replaced, even when it is the newer one", () => {
    const destdir = temporaryDirectory();
    const calls = join(temporaryDirectory(), "calls");
    install(makeBundle("2.0.0"), destdir, ["--yes", "--listen", "10.0.0.5"], environment(destdir, "2.0.0", calls));
    // A downgrade, such as `notlost upgrade --version 1.0.0`, that starts fine.
    expect(install(makeBundle("1.0.0"), destdir, ["--yes"], environment(destdir, "1.0.0", calls)).status).toBe(0);

    const result = install(join(destdir, "opt/notlost/1.0.0/installer"), destdir, ["--rollback"], environment(destdir, "2.0.0", calls));

    expect(result.status).toBe(0);
    expect(current(destdir)).toBe("2.0.0");
  });

  it("--rollback refuses when there is no previous release", () => {
    const destdir = temporaryDirectory();
    const calls = join(temporaryDirectory(), "calls");
    install(makeBundle("1.0.0"), destdir, ["--yes", "--listen", "10.0.0.5"], environment(destdir, "1.0.0", calls));
    const result = install(join(destdir, "opt/notlost/1.0.0/installer"), destdir, ["--rollback"], environment(destdir, "1.0.0", calls));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("no previous release");
    expect(current(destdir)).toBe("1.0.0");
  });
});
