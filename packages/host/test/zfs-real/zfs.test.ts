import { describeZfsContract } from "../../src/contract/zfs.contract.ts";
import { realZfsHarness } from "./harness.ts";

// A pool held by another system cannot be made on one host, so that case stays with the fake and the fixtures.
describeZfsContract("real, on file-backed pools", realZfsHarness);
