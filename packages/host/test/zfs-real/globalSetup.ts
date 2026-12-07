import { spawnSync } from "node:child_process";

/** Refuses to start unless the real ZFS tests can run: root and the `zpool` command. */
export default function setup(): void {
  const problems: string[] = [];
  if (process.getuid?.() !== 0) problems.push("it must run as root (pools are created and destroyed)");
  if (spawnSync("zpool", ["version"], { stdio: "ignore" }).status !== 0) problems.push("`zpool` is not installed or does not work");
  if (problems.length > 0) {
    throw new Error(`The real ZFS tests cannot start: ${problems.join("; ")}. Run \`pnpm test:zfs\` as root on a host with OpenZFS.`);
  }
}
