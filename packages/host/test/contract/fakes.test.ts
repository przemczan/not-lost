import { describeRsyncContract } from "../../src/contract/rsync.contract.ts";
import { describeSmbContract } from "../../src/contract/smb.contract.ts";
import { describeUsbContract } from "../../src/contract/usb.contract.ts";
import { describeZfsContract } from "../../src/contract/zfs.contract.ts";
import { fakeRsyncHarness, fakeSmbHarness, fakeUsbHarness, fakeZfsHarness } from "../support/harnesses.ts";

describeUsbContract("fake", fakeUsbHarness);
describeZfsContract("fake", fakeZfsHarness);
describeSmbContract("fake", fakeSmbHarness);
describeRsyncContract("fake", fakeRsyncHarness);
