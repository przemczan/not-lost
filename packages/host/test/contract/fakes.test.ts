import { describeDiskPreparationContract } from "../../src/contract/diskPreparation.contract.ts";
import { describeFileSystemContract } from "../../src/contract/fileSystem.contract.ts";
import { describeRsyncContract } from "../../src/contract/rsync.contract.ts";
import { describeSmartContract } from "../../src/contract/smart.contract.ts";
import { describeSmbContract } from "../../src/contract/smb.contract.ts";
import { describeUsbContract } from "../../src/contract/usb.contract.ts";
import { describeZfsContract } from "../../src/contract/zfs.contract.ts";
import {
  fakeDiskPreparationHarness,
  fakeFileSystemHarness,
  fakeRsyncHarness,
  fakeSmartHarness,
  fakeSmbHarness,
  fakeUsbHarness,
  fakeZfsHarness,
} from "../support/harnesses.ts";

describeUsbContract("fake", fakeUsbHarness);
describeFileSystemContract("fake", fakeFileSystemHarness);
describeZfsContract("fake", fakeZfsHarness);
describeDiskPreparationContract("fake", fakeDiskPreparationHarness);
describeSmbContract("fake", fakeSmbHarness);
describeRsyncContract("fake", fakeRsyncHarness);
describeSmartContract("fake", fakeSmartHarness);
