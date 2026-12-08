import { chmodSync, lstatSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cli, installedHost, notlost } from "./commands.ts";
import { temporaryDirectory } from "./support.ts";

const modeOf = (path: string) => (lstatSync(path).mode & 0o777).toString(8);
const backups = (root: string) => join(root, "var/lib/notlost/backups");

describe("notlost status", () => {
  it("reports each part in order, passes its arguments to the server's status, and exits 0 when all is fine", () => {
    const host = installedHost();
    writeFileSync(join(backups(host.root), "notlost-20261207T100000Z.sqlite"), "backup");
    const ran = notlost(host, "status --verbose");
    expect(ran.stderr).toBe("");
    expect(ran.status).toBe(0);
    expect(ran.calls).toEqual([
      "id -u",
      "systemctl is-active notlost.service",
      "systemctl is-active notlost-helper.socket",
      "systemctl is-active notlost-helper.service",
      "systemctl show --property=NextElapseUSecRealtime --value notlost-backup.timer",
      "curl --silent --max-time 3 --output /dev/null --write-out %{http_code} http://192.168.1.10:8480/api/health",
      cli("--pipe", "status --verbose"),
    ]);
    expect(ran.stdout).toContain("version 0.1.0");
    expect(ran.stdout).toContain("notlost-backup.timer next run Tue 2026-12-08 03:00:00 UTC");
    expect(ran.stdout).toContain("/etc/notlost/credentials/master.key present, mode 600");
    expect(ran.stdout).toContain("notlost-20261207T100000Z.sqlite");
    expect(ran.stdout).toMatch(/ok +zfs 2\.2\.2/);
  });

  it("reports no backup yet, and goes on, when the backups folder is missing", () => {
    const host = installedHost();
    rmSync(backups(host.root), { recursive: true });
    const ran = notlost(host, "status");
    expect(ran.status).toBe(0);
    expect(ran.stdout).toContain("newest backup: none yet");
    expect(ran.calls.at(-1)).toBe(cli("--pipe", "status"));
  });

  it("exits 1 when the web service is down or the health route does not answer", () => {
    const host = installedHost();
    const ran = notlost(host, "status", {
      stubs: { systemctl: '[[ "$1 $2" == "is-active notlost.service" ]] && echo failed', curl: "printf 000; return 28" },
    });
    expect(ran.status).toBe(1);
    expect(ran.stdout).toMatch(/problem +notlost\.service failed/);
    expect(ran.stdout).toMatch(/problem +http:\/\/192\.168\.1\.10:8480\/api\/health answers 000/);
    expect(ran.stderr).toContain("problem(s)");
  });

  it("exits 1 when a host tool is missing or the key has the wrong mode", () => {
    const host = installedHost();
    chmodSync(join(host.root, "etc/notlost/credentials/master.key"), 0o644);
    const ran = notlost(host, "status", { env: { FAKE_NO_RSYNC: "1" } });
    expect(ran.status).toBe(1);
    expect(ran.stdout).toMatch(/problem +missing rsync not installed/);
    expect(ran.stdout).toMatch(/problem +\/etc\/notlost\/credentials\/master\.key has mode 644, not 600/);
  });
});

describe("notlost doctor", () => {
  const changing = /^(apt-get|chown|install|systemd-sysusers|systemctl (enable|start|stop|disable|restart))/;

  it("finds no problem on a good install and changes nothing", () => {
    const host = installedHost();
    const ran = notlost(host, "doctor");
    expect(ran.stderr).toBe("");
    expect(ran.status).toBe(0);
    expect(ran.calls).toEqual([
      "id -u",
      "zpool list -H",
      "getent passwd notlost",
      "systemctl is-enabled --quiet notlost-helper.socket",
      "systemctl is-enabled --quiet notlost.service",
      "systemctl is-enabled --quiet notlost-backup.timer",
    ]);
  });

  it("exits 1 on each problem and changes nothing", () => {
    const host = installedHost();
    const config = join(host.root, "etc/notlost/config.env");
    chmodSync(config, 0o644);
    const ran = notlost(host, "doctor", {
      env: { FAKE_NO_ZFS: "1" },
      stubs: { getent: "return 2", systemctl: '[[ "$3" != notlost-backup.timer ]]', zpool: "return 1" },
    });
    expect(ran.status).toBe(1);
    expect(ran.stdout).toMatch(/problem +missing zfs not installed/);
    expect(ran.stdout).toMatch(/problem +zpool list -H failed/);
    expect(ran.stdout).toContain("/etc/notlost/config.env has mode 644, not 640");
    expect(ran.stdout).toMatch(/problem +no user notlost/);
    expect(ran.stdout).toMatch(/problem +notlost-backup\.timer is not enabled/);
    expect(ran.stderr).toContain("5 problem(s)");
    expect(ran.calls.filter((call) => changing.test(call))).toEqual([]);
    expect(modeOf(config)).toBe("644");
  });

  it("reports a missing /dev/zfs without running zpool", () => {
    const host = installedHost();
    rmSync(join(host.root, "dev/zfs"));
    const ran = notlost(host, "doctor");
    expect(ran.status).toBe(1);
    expect(ran.stdout).toMatch(/problem +\/dev\/zfs is missing/);
    expect(ran.calls).not.toContain("zpool list -H");
  });
});

describe("notlost setup", () => {
  it("installs only the missing apt packages, puts modes back, creates the user, enables the units, then runs doctor", () => {
    const host = installedHost();
    const config = join(host.root, "etc/notlost/config.env");
    chmodSync(config, 0o644);
    const ran = notlost(host, "setup", { env: { FAKE_NO_RSYNC: "1" } });
    // The stubbed apt-get installs nothing, so the closing doctor still finds rsync missing.
    expect(ran.stderr).toBe("notlost: 1 problem(s); sudo notlost setup fixes what it can.\n");
    expect(ran.status).toBe(1);
    const apt = ran.calls.filter((call) => call.startsWith("apt-get"));
    expect(apt).toEqual(["apt-get install -y -q --no-install-recommends rsync"]);
    expect(modeOf(config)).toBe("640");
    expect(ran.calls).toContain(`chown root:notlost ${config}`);
    expect(ran.calls).toContain(`chown notlost:notlost ${backups(host.root)}`);
    const order = ["apt-get", "systemd-sysusers", "chown", "systemctl enable", "systemctl is-enabled"].map((prefix) =>
      ran.calls.findIndex((call) => call.startsWith(prefix)),
    );
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    expect(ran.calls).toContain("systemd-sysusers /usr/lib/sysusers.d/notlost.conf");
    expect(ran.calls).toContain("systemctl enable notlost-helper.socket notlost.service notlost-backup.timer");
    expect(ran.stdout).toMatch(/problem +missing rsync not installed/);
    expect(ran.stdout).toMatch(/ok +every installed path has the owner and mode/);
  });

  it("installs nothing when every tool is there", () => {
    const ran = notlost(installedHost(), "setup");
    expect(ran.status).toBe(0);
    expect(ran.calls.filter((call) => call.startsWith("apt-get"))).toEqual([]);
  });

  it("only warns about ZFS, never installs it, and ends with doctor's exit code", () => {
    const host = installedHost();
    const ran = notlost(host, "setup", {
      env: { FAKE_NO_ZFS: "1", FAKE_NO_CIFS: "1", FAKE_NO_HDPARM: "1", FAKE_NO_SMARTCTL: "1", FAKE_NO_SGDISK: "1" },
    });
    expect(ran.calls.filter((call) => call.startsWith("apt-get"))).toEqual([
      "apt-get install -y -q --no-install-recommends cifs-utils hdparm smartmontools gdisk",
    ]);
    expect(ran.calls.join("\n")).not.toMatch(/zfs/i);
    expect(ran.stderr).toContain("setup does not install it");
    expect(ran.status).toBe(1);
  });

  it("never touches the master key", () => {
    const host = installedHost();
    const key = join(host.root, "etc/notlost/credentials/master.key");
    chmodSync(key, 0o640);
    const before = readFileSync(key);
    const ran = notlost(host, "setup");
    expect(ran.calls.join("\n")).not.toContain("master.key");
    expect(modeOf(key)).toBe("640");
    expect(readFileSync(key)).toEqual(before);
    expect(ran.status).toBe(1);
  });
});

describe("notlost backup", () => {
  it("runs the server's backup --with-config and prints the files it wrote", () => {
    const ran = notlost(installedHost(), "backup");
    expect(ran.status).toBe(0);
    expect(ran.calls).toEqual(["id -u", cli("--pipe", "backup --with-config")]);
    expect(ran.stdout).toContain("/var/lib/notlost/backups/notlost-20261207T100000Z.sqlite\n");
    expect(ran.stdout).toContain("/var/lib/notlost/backups/notlost-20261207T100000Z.config.env\n");
  });
});

describe("notlost restore", () => {
  it("checks a backup by name, then stops, restores and starts the service", () => {
    const host = installedHost();
    writeFileSync(join(backups(host.root), "notlost-20261207T100000Z.sqlite"), "backup");
    const ran = notlost(host, "restore notlost-20261207T100000Z.sqlite");
    expect(ran.stderr).toBe("");
    expect(ran.status).toBe(0);
    expect(ran.calls).toEqual([
      "id -u",
      cli("--pipe", "restore --check notlost-20261207T100000Z.sqlite"),
      "systemctl is-active --quiet notlost.service",
      "systemctl stop notlost.service",
      cli("--pipe", "restore notlost-20261207T100000Z.sqlite"),
      "systemctl start notlost.service",
    ]);
  });

  it("copies an outside file into the backups as the service user, 0600, and restores the copy", () => {
    const host = installedHost();
    const file = join(temporaryDirectory(), "old.sqlite");
    writeFileSync(file, "backup");
    const ran = notlost(host, `restore '${file}'`);
    expect(ran.status).toBe(0);
    const copy = ran.calls[1] ?? "";
    expect(copy).toMatch(
      new RegExp(`^install -o notlost -g notlost -m 0600 -- ${file} ${backups(host.root)}/restore-\\d{8}T\\d{6}Z\\.sqlite$`),
    );
    const name = copy.split("/").at(-1) ?? "";
    expect(ran.calls.slice(2)).toEqual([
      cli("--pipe", `restore --check ${name}`),
      "systemctl is-active --quiet notlost.service",
      "systemctl stop notlost.service",
      cli("--pipe", `restore ${name}`),
      "systemctl start notlost.service",
    ]);
  });

  it.each([
    [
      "a symlink",
      (folder: string) => {
        const target = join(folder, "real.sqlite");
        writeFileSync(target, "backup");
        symlinkSync(target, join(folder, "link.sqlite"));
        return join(folder, "link.sqlite");
      },
    ],
    ["a device", () => "/dev/null"],
    ["a missing file", (folder: string) => join(folder, "missing.sqlite")],
    ["a folder", (folder: string) => folder],
  ])("refuses %s before anything happens", (_, make) => {
    const ran = notlost(installedHost(), `restore '${make(temporaryDirectory())}'`);
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain("is not a regular file");
    expect(ran.calls).toEqual(["id -u"]);
  });

  it("never stops the service when the check fails", () => {
    const host = installedHost();
    writeFileSync(join(backups(host.root), "bad.sqlite"), "not a database");
    const ran = notlost(host, "restore bad.sqlite", { stubs: { "systemd-run": '[[ "$*" != *"restore --check"* ]]' } });
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain("the service was not stopped");
    expect(ran.calls).toEqual(["id -u", cli("--pipe", "restore --check bad.sqlite")]);
  });

  it("starts the service again when the restore fails", () => {
    const host = installedHost();
    writeFileSync(join(backups(host.root), "b.sqlite"), "backup");
    const ran = notlost(host, "restore b.sqlite", { stubs: { "systemd-run": '[[ "$*" == *"restore --check"* ]] || return 4' } });
    expect(ran.status).toBe(4);
    expect(ran.calls.slice(-3)).toEqual([
      "systemctl stop notlost.service",
      cli("--pipe", "restore b.sqlite"),
      "systemctl start notlost.service",
    ]);
  });

  it("leaves a stopped service stopped", () => {
    const host = installedHost();
    writeFileSync(join(backups(host.root), "b.sqlite"), "backup");
    const ran = notlost(host, "restore b.sqlite", { env: { WEB_ACTIVE_STATUS: "3" } });
    expect(ran.status).toBe(0);
    expect(ran.calls.filter((call) => /systemctl (stop|start)/.test(call))).toEqual([]);
  });

  it.each(["", "a b"])("refuses %j with the usage exit code", (args) => {
    const ran = notlost(installedHost(), `restore ${args}`);
    expect(ran.status).toBe(2);
    expect(ran.calls).toEqual(["id -u"]);
  });
});

describe("notlost reset-admin", () => {
  it("passes piped input to the server's reset-admin through --pipe", () => {
    const ran = notlost(installedHost(), "reset-admin", { input: "a new long password\n" });
    expect(ran.status).toBe(0);
    expect(ran.calls).toEqual(["id -u", cli("--pipe", "reset-admin")]);
    expect(ran.stdinOf(1)).toBe("a new long password\n");
  });
});

describe("notlost migrate-nas-sync", () => {
  const password = "s3cret-smb-password";
  const configText = `{"disks":[{"id":"d1","password":"${password}"}]}`;
  const crontab = [
    "# m h dom mon dow command",
    "0 3 * * * /usr/local/bin/nas-sync run d1 # nas-sync-device:d1",
    "30 4 * * 1 /usr/local/bin/nas-sync run d2 # nas-sync-device:d2",
    "15 1 * * * /usr/bin/other-job",
    "0 5 * * * echo '# nas-sync-device:d3 is not at the end' >/dev/null",
  ].join("\n");
  const tagged = [
    "0 3 * * * /usr/local/bin/nas-sync run d1 # nas-sync-device:d1",
    "30 4 * * 1 /usr/local/bin/nas-sync run d2 # nas-sync-device:d2",
  ];

  function configFile(text = configText): string {
    const file = join(temporaryDirectory(), "config.json");
    writeFileSync(file, text);
    return file;
  }

  it("stops the service, backs up, then imports the framed config and crontab lines, and starts the service again", () => {
    const host = installedHost();
    const config = configFile();
    const ran = notlost(host, `migrate-nas-sync '${config}'`, {
      stubs: {
        crontab: `printf '%s\\n' ${crontab
          .split("\n")
          .map((line) => `'${line.replaceAll("'", "'\\''")}'`)
          .join(" ")}`,
      },
    });
    expect(ran.stderr).toBe("");
    expect(ran.status).toBe(0);
    expect(ran.calls).toEqual([
      "id -u",
      "crontab -l",
      "systemctl is-active --quiet notlost.service",
      "systemctl stop notlost.service",
      cli("--pipe", "backup"),
      cli("--pipe", "import-nas-sync"),
      "systemctl start notlost.service",
    ]);
    expect(ran.stdinOf(5)).toBe(`${configText}\n#notlost-crontab\n${tagged.join("\n")}\n`);
  });

  it("reads the crontab lines from --crontab instead of root's crontab, and passes none when there are none", () => {
    const host = installedHost();
    const config = configFile();
    const cronFile = join(temporaryDirectory(), "crontab");
    writeFileSync(cronFile, `${crontab}\n`);
    const withFile = notlost(host, `migrate-nas-sync '${config}' --crontab '${cronFile}'`);
    expect(withFile.status).toBe(0);
    expect(withFile.calls).not.toContain("crontab -l");
    const importCall = withFile.calls.indexOf(cli("--pipe", "import-nas-sync"));
    expect(withFile.stdinOf(importCall)).toBe(`${configText}\n#notlost-crontab\n${tagged.join("\n")}\n`);

    const none = notlost(host, `migrate-nas-sync '${config}'`);
    expect(none.status).toBe(0);
    const noneImport = none.calls.indexOf(cli("--pipe", "import-nas-sync"));
    expect(none.stdinOf(noneImport)).toBe(`${configText}\n#notlost-crontab\n`);
  });

  it("puts the password only on the import's stdin: never in an argument, a log line or the output", () => {
    const ran = notlost(installedHost(), `migrate-nas-sync '${configFile()}'`);
    expect(ran.status).toBe(0);
    expect(ran.calls.join("\n")).not.toContain(password);
    expect(ran.stdout + ran.stderr).not.toContain(password);
    const stdins = ran.calls.map((_, index) => ran.stdinOf(index));
    expect(stdins.filter((text) => text.includes(password))).toHaveLength(1);
    expect(stdins[ran.calls.indexOf(cli("--pipe", "import-nas-sync"))]).toContain(password);
  });

  it("exits with the import's code and starts the service again after a failed import", () => {
    const ran = notlost(installedHost(), `migrate-nas-sync '${configFile()}'`, {
      stubs: { "systemd-run": 'cat >/dev/null; [[ "$*" != *import-nas-sync ]]' },
    });
    expect(ran.status).toBe(1);
    expect(ran.calls.at(-1)).toBe("systemctl start notlost.service");
  });

  it("starts the service again when the backup fails, without importing", () => {
    const ran = notlost(installedHost(), `migrate-nas-sync '${configFile()}'`, { stubs: { "systemd-run": "return 1" } });
    expect(ran.status).toBe(1);
    expect(ran.calls).not.toContain(cli("--pipe", "import-nas-sync"));
    expect(ran.calls.at(-1)).toBe("systemctl start notlost.service");
  });

  it("leaves a stopped service stopped", () => {
    const ran = notlost(installedHost(), `migrate-nas-sync '${configFile()}'`, { env: { WEB_ACTIVE_STATUS: "3" } });
    expect(ran.status).toBe(0);
    expect(ran.calls.filter((call) => /systemctl (stop|start)/.test(call))).toEqual([]);
    expect(ran.calls).toContain(cli("--pipe", "import-nas-sync"));
  });

  it("refuses a missing file, a symlink and a file over 1 MiB before anything happens", () => {
    const host = installedHost();
    const folder = temporaryDirectory();
    const big = join(folder, "big.json");
    writeFileSync(big, Buffer.alloc(1_048_577, 0x20));
    const link = join(folder, "link.json");
    symlinkSync(configFile(), link);
    for (const file of [join(folder, "missing.json"), link, big]) {
      const ran = notlost(host, `migrate-nas-sync '${file}'`);
      expect(ran.status).toBe(1);
      expect(ran.calls).toEqual(["id -u"]);
    }
    expect(notlost(host, `migrate-nas-sync '${big}'`).stderr).toContain("larger than 1 MiB");
  });

  it("takes input of exactly the import's 1 MiB, and refuses one byte more before stopping the service", () => {
    const framing = "\n#notlost-crontab\n".length;
    const fits = notlost(installedHost(), `migrate-nas-sync '${configFile(" ".repeat(1_048_576 - framing))}'`);
    expect(fits.status).toBe(0);

    const over = notlost(installedHost(), `migrate-nas-sync '${configFile(" ".repeat(1_048_576 - framing + 1))}'`);
    expect(over.status).toBe(1);
    expect(over.stderr).toContain("larger than 1 MiB together");
    expect(over.calls).toEqual(["id -u", "crontab -l"]);
  });

  it.each(["", "a b", "--crontab", "a --bogus"])("refuses %j with the usage exit code", (args) => {
    const ran = notlost(installedHost(), `migrate-nas-sync ${args}`);
    expect(ran.status).toBe(2);
    expect(ran.calls).toEqual(["id -u"]);
  });
});

describe("notlost logs", () => {
  it("passes its arguments to journalctl for the three units", () => {
    const ran = notlost(installedHost(), "logs -f --since today");
    expect(ran.status).toBe(0);
    expect(ran.calls).toEqual([
      "id -u",
      "journalctl -u notlost.service -u notlost-helper.service -u notlost-backup.service -f --since today",
    ]);
  });
});

describe("usage errors", () => {
  it.each(["doctor x", "setup x", "backup x", "reset-admin x", "uninstall --bogus", "uninstall --purge x"])("%s exits 2", (args) => {
    const ran = notlost(installedHost(), args);
    expect(ran.status).toBe(2);
    expect(ran.calls).toEqual(["id -u"]);
  });
});
