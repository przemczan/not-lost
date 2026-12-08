import { describeFileSystemContract } from "../../src/contract/fileSystem.contract.ts";
import { describeZfsContract } from "../../src/contract/zfs.contract.ts";
import { realFileSystemHarness, realZfsHarness } from "./harness.ts";

// A pool held by another system cannot be made on one host, so that case stays with the fake and the fixtures.
describeFileSystemContract("ZfsFileSystem, on file-backed pools", realFileSystemHarness);
describeZfsContract("RealZfsPort, on file-backed pools", realZfsHarness);
