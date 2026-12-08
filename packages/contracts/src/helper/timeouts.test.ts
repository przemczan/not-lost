import { describe, expect, it } from "vitest";
import { helperOperations, isHelperOperation } from "./operations.ts";
import { operationTimeoutMs } from "./timeouts.ts";

describe("operationTimeoutMs", () => {
  it("gives unary operations a minute and the slow ones five", () => {
    expect(operationTimeoutMs("usb.list")).toBe(60_000);
    expect(operationTimeoutMs("pool.import")).toBe(300_000);
    expect(operationTimeoutMs("pool.importForce")).toBe(300_000);
    expect(operationTimeoutMs("pool.export")).toBe(300_000);
    expect(operationTimeoutMs("zfs.destroySnapshots")).toBe(300_000);
    expect(operationTimeoutMs("disk.wipe")).toBe(300_000);
    expect(operationTimeoutMs("pool.create")).toBe(300_000);
    expect(operationTimeoutMs("pool.destroy")).toBe(300_000);
    expect(operationTimeoutMs("disk.writePartitionTable")).toBe(60_000);
  });

  it("leaves runs, entries and file streams without one", () => {
    const timeouts = Object.keys(helperOperations)
      .filter(isHelperOperation)
      .filter((name) => helperOperations[name].kind !== "unary")
      .map((name) => operationTimeoutMs(name));
    expect(timeouts.length).toBeGreaterThan(0);
    expect(timeouts.every((timeout) => timeout === null)).toBe(true);
  });
});
