import { describe, expect, it } from "vitest";
import { readRepoFile } from "./support.ts";

type Unit = Map<string, string[][]>;

/** A unit file as section → [key, value] pairs, in order (a key may repeat). */
function parseUnit(name: string): Unit {
  const unit: Unit = new Map();
  let section = "";
  for (const line of readRepoFile(`deploy/systemd/${name}`).split("\n")) {
    const text = line.trim();
    if (text === "" || text.startsWith("#")) continue;
    const header = /^\[(.+)\]$/.exec(text);
    if (header) {
      section = header[1] ?? "";
      unit.set(section, []);
      continue;
    }
    const [key = "", ...value] = text.split("=");
    unit.get(section)?.push([key, value.join("=")]);
  }
  return unit;
}

const values = (unit: Unit, section: string, key: string): string[] =>
  (unit.get(section) ?? []).filter(([name]) => name === key).map(([, value]) => value ?? "");
const directives = (unit: Unit, section: string): string[] => (unit.get(section) ?? []).map(([key, value]) => `${key}=${value}`);

const spec = readRepoFile("docs/platform/deployment-spec.md");
const web = parseUnit("notlost.service");
const helper = parseUnit("notlost-helper.service");
const socket = parseUnit("notlost-helper.socket");
const backup = parseUnit("notlost-backup.service");
const timer = parseUnit("notlost-backup.timer");

const HELPER_CAPABILITIES = [
  "CAP_SYS_ADMIN",
  "CAP_DAC_OVERRIDE",
  "CAP_DAC_READ_SEARCH",
  "CAP_FOWNER",
  "CAP_CHOWN",
  "CAP_FSETID",
  "CAP_MKNOD",
];
const NAMESPACE_DIRECTIVES = [
  "ProtectSystem",
  "ProtectHome",
  "PrivateTmp",
  "PrivateDevices",
  "ReadOnlyPaths",
  "ReadWritePaths",
  "InaccessiblePaths",
];

const sandbox = (unit: Unit) =>
  directives(unit, "Service").filter((line) =>
    /^(Protect|Private|Restrict|Lock|Remove|Proc|SystemCall|NoNew|Capability|Ambient|Memory|Inaccessible)/.test(line),
  );

describe("notlost.service", () => {
  it("is a notify service run as the service user from the current release", () => {
    expect(values(web, "Service", "Type")).toEqual(["notify"]);
    expect(values(web, "Service", "NotifyAccess")).toEqual(["all"]);
    expect(values(web, "Service", "User")).toEqual(["notlost"]);
    expect(values(web, "Service", "Group")).toEqual(["notlost"]);
    expect(values(web, "Service", "WorkingDirectory")).toEqual(["/opt/notlost/current/server"]);
    expect(values(web, "Service", "ExecStart")).toEqual(["/usr/bin/node --disable-proto=delete dist/main.js"]);
    expect(values(web, "Service", "EnvironmentFile")).toEqual(["/etc/notlost/config.env"]);
    expect(values(web, "Service", "StateDirectory")).toEqual(["notlost"]);
    expect(values(web, "Service", "StateDirectoryMode")).toEqual(["0700"]);
    expect(values(web, "Service", "UMask")).toEqual(["0077"]);
    expect(values(web, "Service", "Restart")).toEqual(["on-failure"]);
    expect(values(web, "Install", "WantedBy")).toEqual(["multi-user.target"]);
  });

  it("waits for the network and the helper's socket", () => {
    expect(values(web, "Unit", "Wants")).toEqual(["network-online.target notlost-helper.socket"]);
    expect(values(web, "Unit", "After")).toEqual(["network-online.target notlost-helper.socket"]);
  });

  it("has the hardening block, with the key and the credentials out of reach", () => {
    expect(values(web, "Service", "CapabilityBoundingSet")).toEqual([""]);
    expect(values(web, "Service", "ProtectSystem")).toEqual(["strict"]);
    expect(values(web, "Service", "SystemCallFilter")).toEqual(["@system-service", "~@privileged @mount"]);
    expect(values(web, "Service", "RestrictAddressFamilies")).toEqual(["AF_UNIX AF_INET AF_INET6"]);
    expect(values(web, "Service", "MemoryDenyWriteExecute")).toEqual(["no"]);
    expect(values(web, "Service", "InaccessiblePaths")).toEqual(["/etc/notlost/credentials"]);
  });

  it("has no LoadCredential and no RuntimeDirectory", () => {
    const keys = (web.get("Service") ?? []).map(([key]) => key);
    expect(keys).not.toContain("LoadCredential");
    expect(keys).not.toContain("RuntimeDirectory");
  });

  it("sets only NOTLOST_DATABASE_PATH for the database", () => {
    const environment = values(web, "Service", "Environment");
    expect(environment).toEqual(
      expect.arrayContaining([
        "NODE_ENV=production",
        "NOTLOST_DATABASE_PATH=/var/lib/notlost/notlost.db",
        "NOTLOST_HELPER_SOCKET=/run/notlost/helper.sock",
      ]),
    );
    expect(readRepoFile("deploy/systemd/notlost.service")).not.toContain("NOTLOST_DB_PATH");
  });

  it("lists every hardening setting in deployment-spec.md with its reason", () => {
    const hardening = directives(web, "Service").filter((line) =>
      /^(Protect|Private|Restrict|Lock|Remove|Proc|SystemCall|NoNew|Capability|Ambient|Memory|Inaccessible)/.test(line),
    );
    expect(hardening.length).toBeGreaterThan(20);
    for (const line of hardening) expect(spec, line).toContain(`\`${line}\``);
  });
});

describe("notlost-helper.socket", () => {
  it("is the user's socket, readable by no one else", () => {
    expect(values(socket, "Socket", "ListenStream")).toEqual(["/run/notlost/helper.sock"]);
    expect(values(socket, "Socket", "SocketUser")).toEqual(["notlost"]);
    expect(values(socket, "Socket", "SocketGroup")).toEqual(["notlost"]);
    expect(values(socket, "Socket", "SocketMode")).toEqual(["0600"]);
    expect(values(socket, "Socket", "DirectoryMode")).toEqual(["0755"]);
    expect(values(socket, "Socket", "Accept")).toEqual(["no"]);
    expect(values(socket, "Install", "WantedBy")).toEqual(["sockets.target"]);
  });
});

describe("notlost-helper.service", () => {
  it("runs as root from the current release, started by its socket", () => {
    const keys = (helper.get("Service") ?? []).map(([key]) => key);
    expect(keys).not.toContain("User");
    expect(values(helper, "Service", "ExecStart")).toEqual([
      "/usr/bin/node --disable-proto=delete /opt/notlost/current/helper/dist/main.js",
    ]);
    expect(values(helper, "Unit", "Requires")).toEqual(["notlost-helper.socket"]);
    expect(values(helper, "Unit", "After")).toEqual(["notlost-helper.socket"]);
    expect(helper.has("Install")).toBe(false);
    expect(values(helper, "Service", "Restart")).toEqual(["on-failure"]);
    expect(values(helper, "Service", "KillMode")).toEqual(["mixed"]);
    expect(values(helper, "Service", "TimeoutStopSec")).toEqual(["30s"]);
    expect(values(helper, "Service", "EnvironmentFile")).toEqual(["/etc/notlost/config.env"]);
  });

  it("sets its paths, and only NOTLOST_DATABASE_PATH for the database", () => {
    expect(values(helper, "Service", "Environment").toSorted()).toEqual(
      [
        "NOTLOST_DATABASE_PATH=/var/lib/notlost/notlost.db",
        "NOTLOST_HELPER_SOCKET=/run/notlost/helper.sock",
        "NOTLOST_HELPER_PEER_USER=notlost",
        "NOTLOST_KEY_PATH=/etc/notlost/credentials/master.key",
        "NOTLOST_SMB_MOUNT_ROOT=/run/notlost/mnt",
        "PATH=/usr/sbin:/usr/bin:/sbin:/bin",
      ].toSorted(),
    );
  });

  it("serves only its socket's user", () => {
    const peerUser = values(helper, "Service", "Environment").find((line) => line.startsWith("NOTLOST_HELPER_PEER_USER="));
    expect(peerUser).toBe(`NOTLOST_HELPER_PEER_USER=${values(socket, "Socket", "SocketUser")[0]}`);
  });

  it("has no mount namespace", () => {
    const keys = (helper.get("Service") ?? []).map(([key]) => key);
    for (const name of NAMESPACE_DIRECTIVES) expect(keys).not.toContain(name);
    expect(keys.filter((key) => key?.startsWith("ProtectKernel"))).toEqual([]);
    expect(spec).toMatch(/no mount namespace/i);
    expect(spec).toContain("/sys/bus/usb/drivers/usb/bind");
  });

  it("has exactly the capabilities deployment-spec.md lists, each with a reason", () => {
    const [capabilities = ""] = values(helper, "Service", "CapabilityBoundingSet");
    expect(capabilities.split(" ").toSorted()).toEqual(HELPER_CAPABILITIES.toSorted());
    for (const capability of HELPER_CAPABILITIES) expect(spec).toMatch(new RegExp(`^\\| \`${capability}\` +\\|`, "m"));
    expect(spec).not.toMatch(/^\| `CAP_SYS_RAWIO`/m);
  });

  it("has the planned hardening", () => {
    expect(values(helper, "Service", "NoNewPrivileges")).toEqual(["yes"]);
    expect(values(helper, "Service", "RestrictAddressFamilies")).toEqual(["AF_UNIX AF_INET AF_INET6 AF_NETLINK"]);
    expect(values(helper, "Service", "RestrictNamespaces")).toEqual(["yes"]);
    expect(values(helper, "Service", "RestrictRealtime")).toEqual(["yes"]);
    expect(values(helper, "Service", "LockPersonality")).toEqual(["yes"]);
    expect(values(helper, "Service", "SystemCallArchitectures")).toEqual(["native"]);
    expect(values(helper, "Service", "SystemCallFilter")).toEqual(["@system-service @mount"]);
    expect(values(helper, "Service", "UMask")).toEqual(["0077"]);
    expect(values(helper, "Service", "DevicePolicy")).toEqual(["closed"]);
    expect(values(helper, "Service", "DeviceAllow")).toEqual(["/dev/zfs rw", "block-sd rw"]);
    for (const line of directives(helper, "Service").filter((entry) =>
      /^(NoNew|Restrict|Lock|SystemCall|DevicePolicy|DeviceAllow|Memory)/.test(entry),
    )) {
      expect(spec, line).toContain(`\`${line}\``);
    }
  });
});

describe("notlost-backup.service and its timer", () => {
  it("runs the backup command once, as the service user", () => {
    expect(values(backup, "Service", "Type")).toEqual(["oneshot"]);
    expect(values(backup, "Service", "User")).toEqual(["notlost"]);
    expect(values(backup, "Service", "WorkingDirectory")).toEqual(["/opt/notlost/current/server"]);
    expect(values(backup, "Service", "ExecStart")).toEqual(["/usr/bin/node --disable-proto=delete dist/cli.js backup"]);
    expect(values(backup, "Service", "Environment")).toContain("NOTLOST_DATABASE_PATH=/var/lib/notlost/notlost.db");
  });

  it("has the web unit's sandbox", () => {
    expect(sandbox(backup)).toEqual(sandbox(web));
  });

  it("runs daily, and at the next boot after a missed day", () => {
    expect(values(timer, "Timer", "OnCalendar")).toEqual(["daily"]);
    expect(values(timer, "Timer", "Persistent")).toEqual(["true"]);
    expect(values(timer, "Timer", "RandomizedDelaySec")).toEqual(["30m"]);
    expect(values(timer, "Install", "WantedBy")).toEqual(["timers.target"]);
  });
});
