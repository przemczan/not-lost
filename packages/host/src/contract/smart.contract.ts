import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InvalidBlockDevice } from "../errors.ts";
import type { SmartPort } from "../ports/smart.ts";

export interface SmartHarness {
  readonly port: SmartPort;
  /** A healthy SATA disk behind a bridge that passes SMART through. */
  addHealthyDisk(blockDevice: string): Promise<void>;
  /** A disk behind a USB bridge that passes no SMART data through. */
  addDiskWithoutPassThrough(blockDevice: string): Promise<void>;
  cleanup(): Promise<void>;
}

export function describeSmartContract(name: string, makeHarness: () => Promise<SmartHarness>): void {
  describe(`SmartPort contract: ${name}`, () => {
    let harness: SmartHarness;
    beforeEach(async () => {
      harness = await makeHarness();
    });
    afterEach(async () => {
      await harness.cleanup();
    });

    it("reads a healthy disk's report by its kernel name", async () => {
      await harness.addHealthyDisk("sdb");
      expect(await harness.port.read("sdb")).toMatchObject({
        kind: "report",
        report: {
          protocol: "ata",
          passed: true,
          reallocatedSectors: 0,
          attributes: expect.arrayContaining([expect.objectContaining({ id: 5, failing: null })]),
          nvme: null,
        },
      });
    });

    it("answers unavailable, with a reason, for a bridge without pass-through", async () => {
      await harness.addDiskWithoutPassThrough("sdc");
      expect(await harness.port.read("sdc")).toEqual({ kind: "unavailable", reason: expect.stringMatching(/\S/) });
    });

    it("refuses a path or anything but a whole disk's kernel name", async () => {
      for (const blockDevice of ["/dev/sdb", "sdb1", "../sdb", "nvme0n1", "sdb "]) {
        await expect(harness.port.read(blockDevice)).rejects.toBeInstanceOf(InvalidBlockDevice);
      }
    });
  });
}
