import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { install, makeBundle, repoRoot, sourced, temporaryDirectory, type Run } from "./support.ts";

export const wrapperScript = join(repoRoot, "deploy/bin/notlost");

/** The start of every log line of a server entry run through systemd-run. */
export const cli = (mode: "--pipe" | "--pty", args: string) =>
  `systemd-run ${mode} /usr/bin/node --disable-proto=delete dist/cli.js ${args}`;

/**
 * Stand-ins for the host commands the wrapper runs, as bash function bodies. Each runs after its call is
 * logged as `name arg arg…`. The wrapper resets PATH, so they are shell functions defined after it is
 * sourced; `return`, never `exit`.
 */
export const defaultStubs: Readonly<Record<string, string>> = {
  id: "echo 0",
  systemctl: `case "$1" in
  is-active) if [[ "$2" == --quiet ]]; then return "\${WEB_ACTIVE_STATUS:-0}"; fi; echo active ;;
  is-enabled) return 0 ;;
  show) echo "Tue 2026-12-08 03:00:00 UTC" ;;
esac`,
  // Without a body of its own, a server entry succeeds and `backup --with-config` prints two paths.
  "systemd-run": `case "$*" in
  *"backup --with-config") printf '/var/lib/notlost/backups/notlost-20261207T100000Z.sqlite\\n/var/lib/notlost/backups/notlost-20261207T100000Z.config.env\\n' ;;
esac`,
  journalctl: "",
  crontab: "return 1",
  "apt-get": "",
  curl: "printf 200",
  zpool: "",
  install: "",
  chown: "",
  getent: "",
  "systemd-sysusers": "",
};

export interface Harness {
  /** A DESTDIR install of release 0.1.0 the wrapper sees through NOTLOST_ROOT. */
  readonly root: string;
}

/** A DESTDIR install with fake host tools (FAKE_NO_ZFS, FAKE_NO_RSYNC, FAKE_NO_CIFS, FAKE_NO_HDPARM, FAKE_NO_SMARTCTL, FAKE_NO_SGDISK turn one off) and a /dev/zfs. */
export function installedHost(): Harness {
  const root = temporaryDirectory();
  const installed = install(makeBundle("0.1.0"), root);
  if (installed.status !== 0) throw new Error(installed.stderr);
  writeFileSync(
    join(root, "opt/notlost/0.1.0/installer/deploy/lib/host-tools.sh"),
    `check_zfs() { if [[ -n "\${FAKE_NO_ZFS:-}" ]]; then echo "missing zfs not installed"; return 1; fi; echo "ok zfs 2.2.2"; }
check_rsync() { if [[ -n "\${FAKE_NO_RSYNC:-}" ]]; then echo "missing rsync not installed"; return 1; fi; echo "ok rsync version 3.2.7"; }
check_mount_cifs() { if [[ -n "\${FAKE_NO_CIFS:-}" ]]; then echo "missing mount.cifs not installed"; return 1; fi; echo "ok mount.cifs /sbin/mount.cifs"; }
check_hdparm() { if [[ -n "\${FAKE_NO_HDPARM:-}" ]]; then echo "missing hdparm not installed"; return 1; fi; echo "ok hdparm /usr/sbin/hdparm"; }
check_smartctl() { if [[ -n "\${FAKE_NO_SMARTCTL:-}" ]]; then echo "missing smartctl not installed"; return 1; fi; echo "ok smartctl /usr/sbin/smartctl"; }
check_sgdisk() { if [[ -n "\${FAKE_NO_SGDISK:-}" ]]; then echo "missing sgdisk not installed"; return 1; fi; echo "ok sgdisk /usr/sbin/sgdisk"; }
check_wipefs() { echo "ok wipefs /usr/sbin/wipefs"; }
check_lsblk() { echo "ok lsblk /usr/bin/lsblk"; }
check_udevadm() { echo "ok udevadm /usr/bin/udevadm"; }
check_host_tools() { local status=0; check_zfs || status=1; check_rsync || status=1; check_mount_cifs || status=1; check_hdparm || status=1; check_smartctl || status=1; check_sgdisk || status=1; check_wipefs || status=1; check_lsblk || status=1; check_udevadm || status=1; return "$status"; }
`,
  );
  mkdirSync(join(root, "dev"));
  writeFileSync(join(root, "dev/zfs"), "");
  return { root };
}

export interface Ran extends Run {
  /** Every stubbed call, in order. */
  readonly calls: string[];
  /** What the call on a line (an index into `calls`) of systemd-run read on stdin. */
  readonly stdinOf: (call: number) => string;
}

export interface WrapperOptions {
  readonly stubs?: Readonly<Record<string, string>>;
  readonly env?: NodeJS.ProcessEnv;
  readonly input?: string;
}

/** Runs `notlost <args>` (a bash word list) against the harness's install, with the stubs. */
export function notlost(harness: Harness, args: string, options: WrapperOptions = {}): Ran {
  const log = join(temporaryDirectory(), "calls");
  const stubs = { ...defaultStubs, ...options.stubs };
  const functions = Object.entries(stubs).map(([name, body]) => {
    if (name === "systemd-run") {
      // Logs the mode and the command after `--`, and keeps what the command read on stdin.
      return `systemd-run() { local mode="$2" n; while [[ "$1" != -- ]]; do shift; done; shift
__log "systemd-run $mode" "$@"; n=$(wc -l <'${log}'); [[ "$mode" == --pty ]] || cat >'${log}'".stdin.$n"
${body}
}`;
    }
    return `${name}() { __log ${name} "$@"\n${body}\n}`;
  });
  const snippet = [
    `__log() { local line="$1" argument; shift; for argument in "$@"; do line+=" $argument"; done; printf '%s\\n' "$line" >>'${log}'; }`,
    ...functions,
    `main ${args}`,
  ].join("\n");
  writeFileSync(log, "");
  const ran = sourced(wrapperScript, snippet, { env: { NOTLOST_ROOT: harness.root, ...options.env }, input: options.input ?? "" });
  const calls = readFileSync(log, "utf8").split("\n").filter(Boolean);
  const stdinOf = (call: number) => {
    const file = `${log}.stdin.${call + 1}`;
    return existsSync(file) ? readFileSync(file, "utf8") : "";
  };
  return { ...ran, calls, stdinOf };
}
