import { describe } from "vitest";
import { describeDiskPreparationContract } from "../../src/contract/diskPreparation.contract.ts";
import { describeRsyncContract } from "../../src/contract/rsync.contract.ts";
import { describeSmartContract } from "../../src/contract/smart.contract.ts";
import { describeSmbContract } from "../../src/contract/smb.contract.ts";
import { describeUsbContract } from "../../src/contract/usb.contract.ts";
import {
  hasRsync,
  mountInfoSmbHarness,
  realRsyncHarness,
  recordedSmartHarness,
  simulatedDiskPreparationHarness,
  sysfsUsbHarness,
} from "../support/harnesses.ts";

describeUsbContract("real over a temporary sysfs tree", sysfsUsbHarness);
describeSmbContract("real isMounted over a temporary mountinfo file", mountInfoSmbHarness);
describeSmartContract("real over recorded smartctl output", recordedSmartHarness);
// On loop devices too, as root: see test/disk-real and `pnpm test:disk`.
describeDiskPreparationContract("real over simulated lsblk, wipefs and sgdisk", simulatedDiskPreparationHarness);

// The real ZFS contract needs root and a ZFS host: see test/zfs-real and `pnpm test:zfs`.
describe.skipIf(!hasRsync)("real rsync (skipped when rsync is not installed)", () => {
  describeRsyncContract("real between temporary directories", realRsyncHarness);
});
