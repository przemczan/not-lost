import { CommandFailed, InvalidBlockDevice } from "../errors.ts";
import type { SmartPort, SmartReading } from "../ports/smart.ts";
import { KERNEL_DISK_NAME } from "../ports/usb.ts";
import { ADAPTER_WITHOUT_PASS_THROUGH, parseSmartctlOutput, smartctlOutcome, type SmartctlOutcome } from "./parse/smartctl.ts";
import type { CommandRunner } from "./runner.ts";
import { SMART_TIMEOUT_MS } from "./timeouts.ts";

export interface RealSmartPortOptions {
  readonly runner: CommandRunner;
}

/** `smartctl -d sat` first, which most USB SATA bridges need, then smartctl's own detection, which knows the NVMe bridges. */
const DEVICE_TYPES: readonly (readonly string[])[] = [["-d", "sat"], []];

export class RealSmartPort implements SmartPort {
  private readonly runner: CommandRunner;

  constructor({ runner }: RealSmartPortOptions) {
    this.runner = runner;
  }

  async read(blockDevice: string): Promise<SmartReading> {
    if (!KERNEL_DISK_NAME.test(blockDevice)) throw new InvalidBlockDevice(blockDevice);
    for (const deviceType of DEVICE_TYPES) {
      const outcome = await this.attempt([...deviceType, `/dev/${blockDevice}`]);
      if (outcome.kind === "report") return { kind: "report", report: outcome.report };
      if (outcome.kind === "unavailable") return { kind: "unavailable", reason: outcome.reason };
    }
    return { kind: "unavailable", reason: ADAPTER_WITHOUT_PASS_THROUGH };
  }

  /** One smartctl run. Throws `CommandFailed` when smartctl could not run as asked, rather than answering for the disk. */
  private async attempt(deviceArguments: readonly string[]): Promise<Exclude<SmartctlOutcome, { kind: "failed" }>> {
    const argv = ["smartctl", "--json", "-x", ...deviceArguments];
    const result = await this.runner.run(argv, { timeoutMs: SMART_TIMEOUT_MS });
    const outcome = smartctlOutcome(result.exitCode, parseSmartctlOutput(result.stdout));
    if (outcome.kind === "failed")
      throw new CommandFailed(argv, result.exitCode, result.stderr.trim() === "" ? outcome.detail : result.stderr);
    return outcome;
  }
}
