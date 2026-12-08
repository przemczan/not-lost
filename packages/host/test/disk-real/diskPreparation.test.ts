import { describeDiskPreparationContract } from "../../src/contract/diskPreparation.contract.ts";
import { loopDeviceHarness } from "./harness.ts";

describeDiskPreparationContract("real, on loop devices", loopDeviceHarness);
