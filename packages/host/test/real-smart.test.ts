import { beforeEach, describe, expect, it } from "vitest";
import { CommandFailed, CommandNotFound, CommandTimedOut, InvalidBlockDevice } from "../src/errors.ts";
import { RealSmartPort } from "../src/real/smart.ts";
import { SMART_TIMEOUT_MS } from "../src/real/timeouts.ts";
import { readFixture } from "./support/fixture.ts";
import { RecordingRunner } from "./support/recordingRunner.ts";

const fixture = (name: string, exitCode: number) => ({ exitCode, stdout: readFixture(`smartctl/${name}`) });
const satArgv = (name: string) => ["smartctl", "--json", "-x", "-d", "sat", `/dev/${name}`];
const autoArgv = (name: string) => ["smartctl", "--json", "-x", `/dev/${name}`];

describe("real SMART adapter on a recording runner", () => {
  let runner: RecordingRunner;
  let port: RealSmartPort;
  beforeEach(() => {
    runner = new RecordingRunner();
    port = new RealSmartPort({ runner });
  });

  it("runs smartctl -x with SAT pass-through on the disk's own device node, once when that answers", async () => {
    runner.reply(fixture("sat-healthy.txt", 0));
    const reading = await port.read("sdb");
    expect(reading).toMatchObject({ kind: "report", report: { protocol: "ata", passed: true, model: "WDC WD40EFRX-68N32N0" } });
    expect(runner.calls).toEqual([{ argv: satArgv("sdb"), options: { timeoutMs: SMART_TIMEOUT_MS } }]);
  });

  it("reads the report whatever bits 2 to 7 of the exit status say", async () => {
    runner.reply(fixture("sat-failed.txt", 216)).reply(fixture("sat-worn.txt", 64));
    expect(await port.read("sdd")).toMatchObject({ kind: "report", report: { passed: false, pendingSectors: 1200 } });
    expect(await port.read("sdc")).toMatchObject({ kind: "report", report: { passed: true, reallocatedSectors: 48 } });
    expect(runner.calls).toHaveLength(2);
  });

  it("tries smartctl's own detection when the bridge refuses SAT, which finds an NVMe bridge", async () => {
    runner.reply(fixture("sat-no-pass-through.txt", 2)).reply(fixture("auto-nvme-jmicron.txt", 0));
    expect(await port.read("sdh")).toMatchObject({ kind: "report", report: { protocol: "nvme", nvme: { percentageUsed: 3 } } });
    expect(runner.argvs).toEqual([satArgv("sdh"), autoArgv("sdh")]);
  });

  it("answers unavailable for a bridge without pass-through once both tries fail", async () => {
    runner.reply(fixture("sat-no-pass-through.txt", 2)).reply(fixture("auto-unknown-bridge.txt", 1));
    expect(await port.read("sde")).toEqual({ kind: "unavailable", reason: "This USB adapter doesn't pass SMART data through." });
    runner.reply(fixture("sat-no-pass-through.txt", 2)).reply(fixture("auto-scsi-only.txt", 4));
    expect(await port.read("sdf")).toEqual({ kind: "unavailable", reason: "This USB adapter doesn't pass SMART data through." });
    expect(runner.argvs).toEqual([satArgv("sde"), autoArgv("sde"), satArgv("sdf"), autoArgv("sdf")]);
  });

  it("answers unavailable without a second try when the disk itself has no SMART", async () => {
    runner.reply(fixture("sat-no-smart.txt", 4));
    expect(await port.read("sdg")).toEqual({ kind: "unavailable", reason: "The disk doesn't support SMART." });
    expect(runner.calls).toHaveLength(1);
  });

  it("fails when smartctl prints no JSON or may not open the device", async () => {
    runner.reply({ exitCode: 1, stderr: "smartctl: unrecognized option '--json'\n" });
    await expect(port.read("sdb")).rejects.toThrow(/unrecognized option/);
    runner.reply({
      exitCode: 2,
      stdout: JSON.stringify({
        smartctl: { messages: [{ string: "Smartctl open device: /dev/sdb [SAT] failed: Operation not permitted" }] },
      }),
    });
    const error = await port.read("sdb").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CommandFailed);
    expect(error).toMatchObject({ exitCode: 2, argv: satArgv("sdb"), message: expect.stringContaining("Operation not permitted") });
  });

  it("lets a missing smartctl or a timeout through", async () => {
    const missing = new RealSmartPort({
      runner: { run: () => Promise.reject(new CommandNotFound("smartctl")), stream: (argv, options) => runner.stream(argv, options) },
    });
    await expect(missing.read("sdb")).rejects.toBeInstanceOf(CommandNotFound);
    const slow = new RealSmartPort({
      runner: {
        run: (argv) => Promise.reject(new CommandTimedOut(argv, SMART_TIMEOUT_MS)),
        stream: (argv, options) => runner.stream(argv, options),
      },
    });
    await expect(slow.read("sdb")).rejects.toBeInstanceOf(CommandTimedOut);
  });

  it("refuses anything but a whole disk's kernel name, without running anything", async () => {
    for (const name of ["/dev/sdb", "sdb1", "../sda", "nvme0n1", "sd", "sdb ", "-d"]) {
      await expect(port.read(name)).rejects.toBeInstanceOf(InvalidBlockDevice);
    }
    expect(runner.calls).toEqual([]);
  });
});
