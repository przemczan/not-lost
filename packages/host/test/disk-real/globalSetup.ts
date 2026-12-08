import { spawnSync } from "node:child_process";

const TOOLS = ["losetup", "sgdisk", "wipefs", "lsblk", "udevadm"];

/** Refuses to start unless the loop-device tests can run: root and every tool the harness and the adapter run. */
export default function setup(): void {
  const problems: string[] = [];
  if (process.getuid?.() !== 0) problems.push("it must run as root (loop devices are attached and partitioned)");
  for (const tool of TOOLS) {
    if (spawnSync(tool, ["--version"], { stdio: "ignore" }).status !== 0) problems.push(`\`${tool}\` is not installed or does not work`);
  }
  if (problems.length > 0) {
    throw new Error(`The loop-device tests cannot start: ${problems.join("; ")}. Run \`pnpm test:disk\` as root on a Linux host.`);
  }
}
