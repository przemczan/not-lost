import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { repoRoot, run, sourced, temporaryDirectory } from "./support.ts";

export const wrapperScript = join(repoRoot, "deploy/bin/notlost");

const ELEVEN = [
  "status",
  "setup",
  "doctor",
  "upgrade",
  "rollback",
  "backup",
  "restore",
  "reset-admin",
  "migrate-nas-sync",
  "uninstall",
  "logs",
];

/** Runs the wrapper's `main` with `id` faked, so the test needs not be root. */
function dispatch(args: string, options: { uid?: number; installRoot?: string } = {}) {
  const env = options.installRoot === undefined ? {} : { NOTLOST_INSTALL_ROOT: options.installRoot };
  return sourced(wrapperScript, `id() { echo ${options.uid ?? 0}; }; main ${args}`, { env });
}

/** A temp install root whose installer scripts print their name and arguments. */
function stubInstallRoot(): string {
  const root = temporaryDirectory();
  const installer = join(root, "current", "installer");
  mkdirSync(installer, { recursive: true });
  for (const name of ["bootstrap-install.sh", "install.sh"]) {
    const file = join(installer, name);
    writeFileSync(file, `#!/bin/bash\nprintf '%s' "${name}"\nfor argument in "$@"; do printf ' [%s]' "$argument"; done\necho\n`);
    chmodSync(file, 0o755);
  }
  return root;
}

describe("the notlost wrapper", () => {
  it("is valid bash", () => {
    expect(run("bash", ["-n", wrapperScript]).status).toBe(0);
  });

  it("refuses anyone but root", () => {
    const ran = dispatch("upgrade", { uid: 1000, installRoot: stubInstallRoot() });
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain("run it as root");
    expect(ran.stdout).toBe("");
  });

  it.each(["", "help", "--help", "-h"])("shows the help for %j, without root, listing all eleven commands", (args) => {
    const ran = dispatch(args, { uid: 1000 });
    expect(ran.status).toBe(0);
    for (const name of ELEVEN) expect(ran.stdout).toMatch(new RegExp(`^ {2}${name}\\b`, "m"));
  });

  it("upgrade runs the bootstrap installer without arguments", () => {
    const ran = dispatch("upgrade", { installRoot: stubInstallRoot() });
    expect(ran.status).toBe(0);
    expect(ran.stdout).toBe("bootstrap-install.sh\n");
  });

  it("upgrade --version passes the version on", () => {
    const ran = dispatch("upgrade --version v1.2.3", { installRoot: stubInstallRoot() });
    expect(ran.status).toBe(0);
    expect(ran.stdout).toBe("bootstrap-install.sh [--version] [v1.2.3]\n");
  });

  it.each(["--version", "--bogus", "v1 v2"])("refuses upgrade %s with the usage exit code", (args) => {
    const ran = dispatch(`upgrade ${args}`, { installRoot: stubInstallRoot() });
    expect(ran.status).toBe(2);
    expect(ran.stdout).toBe("");
  });

  it("rollback runs the installer with --rollback", () => {
    const ran = dispatch("rollback", { installRoot: stubInstallRoot() });
    expect(ran.status).toBe(0);
    expect(ran.stdout).toBe("install.sh [--rollback]\n");
  });

  it("refuses an unknown command", () => {
    const ran = dispatch("drop-database");
    expect(ran.status).toBe(2);
    expect(ran.stderr).toContain("unknown command: drop-database");
  });

  it.each(["--pipe", "--pty"])("run_as_service_user %s passes the mode and the service's sandbox to systemd-run", (mode) => {
    const bin = join(temporaryDirectory(), "bin");
    mkdirSync(bin);
    const stub = join(bin, "systemd-run");
    writeFileSync(stub, '#!/bin/bash\nprintf "[%s]\\n" "$@"\n');
    chmodSync(stub, 0o755);
    // The wrapper resets PATH when sourced, so the stub is a function that calls the file.
    const ran = sourced(wrapperScript, `systemd-run() { "${stub}" "$@"; }; run_as_service_user ${mode} /usr/bin/node dist/x.js a`);
    expect(ran.status).toBe(0);
    const lines = ran.stdout.split("\n");
    expect(lines.slice(0, 4)).toEqual(["[--wait]", `[${mode}]`, "[--collect]", "[--description=notlost /usr/bin/node]"]);
    expect(lines).not.toContain(mode === "--pipe" ? "[--pty]" : "[--pipe]");
    const properties = lines.flatMap((line, index) => (lines[index - 1] === "[-p]" ? [line.slice(1, -1)] : []));
    expect(properties).toEqual(
      expect.arrayContaining([
        "User=notlost",
        "Group=notlost",
        "WorkingDirectory=/opt/notlost/current/server",
        "EnvironmentFile=/etc/notlost/config.env",
        "Environment=NODE_ENV=production NOTLOST_DATABASE_PATH=/var/lib/notlost/notlost.db NOTLOST_HELPER_SOCKET=/run/notlost/helper.sock",
        "StateDirectory=notlost",
        "StateDirectoryMode=0700",
        "UMask=0077",
        "ProtectSystem=strict",
        "ProtectHome=yes",
        "PrivateTmp=yes",
        "PrivateDevices=yes",
        "NoNewPrivileges=yes",
        "CapabilityBoundingSet=",
        "InaccessiblePaths=/etc/notlost/credentials",
        "RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6",
        "SystemCallFilter=@system-service",
        "SystemCallFilter=~@privileged @mount",
        "SystemCallArchitectures=native",
        "RestrictNamespaces=yes",
        "LockPersonality=yes",
        "ProtectKernelTunables=yes",
        "ProtectKernelModules=yes",
        "ProtectKernelLogs=yes",
        "ProtectControlGroups=yes",
        "ProtectClock=yes",
        "ProtectHostname=yes",
        "RestrictRealtime=yes",
        "RestrictSUIDSGID=yes",
        "ProcSubset=pid",
        "ProtectProc=invisible",
        "RemoveIPC=yes",
        "MemoryDenyWriteExecute=no",
      ]),
    );
    expect(lines.slice(-5, -1)).toEqual(["[--]", "[/usr/bin/node]", "[dist/x.js]", "[a]"]);
  });

  it.each(["", "--tty /usr/bin/node", "/usr/bin/node dist/x.js"])("run_as_service_user refuses %j without a mode", (args) => {
    const ran = sourced(wrapperScript, `systemd-run() { echo ran; }; run_as_service_user ${args}`);
    expect(ran.status).toBe(1);
    expect(ran.stdout).toBe("");
  });
});
