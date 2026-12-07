import { execFile } from "node:child_process";
import { promisify } from "node:util";

export type RunCommand = (file: string, args: readonly string[]) => Promise<unknown>;

const runWithExecFile: RunCommand = (file, args) => promisify(execFile)(file, [...args]);

/** Tells systemd the service is ready (the unit is `Type=notify`). Only a service started by systemd has `NOTIFY_SOCKET`. A failure rejects. */
export async function notifyReady(env: NodeJS.ProcessEnv, run: RunCommand = runWithExecFile): Promise<void> {
  if (!env["NOTIFY_SOCKET"]) return;
  await run("systemd-notify", ["--ready"]);
}
