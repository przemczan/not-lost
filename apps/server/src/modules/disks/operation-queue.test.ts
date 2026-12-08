import { describe, expect, it } from "vitest";
import { lockKeys, OperationQueue } from "./operation-queue.ts";

function gate(): { readonly opened: Promise<void>; open(): void } {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { opened: promise, open: resolve };
}

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe("lockKeys", () => {
  it("takes the Pools by id, then the Disks by id, each once", () => {
    expect(lockKeys(["p2", "p1", "p2"], ["d3", "d1", "d2"])).toEqual(["pool:p1", "pool:p2", "disk:d1", "disk:d2", "disk:d3"]);
  });
});

describe("the operation queue", () => {
  it("runs an operation holding all its keys, after what runs on any of them", async () => {
    const queue = new OperationQueue();
    const log: string[] = [];
    const read = gate();
    const reading = queue.run("disk:d1", async () => {
      log.push("read start");
      await read.opened;
      log.push("read end");
    });
    const waking = queue.runHolding(lockKeys(["p1"], ["d1", "d2"]), async () => {
      log.push("wake");
    });
    await settle();
    expect(log).toEqual(["read start"]);

    read.open();
    await Promise.all([reading, waking]);
    expect(log).toEqual(["read start", "read end", "wake"]);
  });

  it("lets two Pools that share Disks never wait on each other, whatever order their Disks were given in", async () => {
    const queue = new OperationQueue();
    const log: string[] = [];
    const first = gate();
    const one = queue.runHolding(lockKeys(["p1"], ["d2", "d1"]), async () => {
      log.push("p1");
      await first.opened;
    });
    const two = queue.runHolding(lockKeys(["p2"], ["d1", "d2"]), async () => {
      log.push("p2");
    });
    const other = queue.run("disk:d3", async () => {
      log.push("d3");
    });
    await settle();
    expect(log.toSorted()).toEqual(["d3", "p1"]);

    first.open();
    await Promise.all([one, two, other]);
    expect(log.at(-1)).toBe("p2");
  });
});
