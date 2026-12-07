import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HelperUnavailable, type HelperClient, type RsyncRunHandle } from "../../../helper/index.ts";
import { systemTimers } from "./env.ts";
import { RUN_LOG_BATCH_MS } from "./limits.ts";
import { RunHarness } from "./test-kit.ts";

/** A helper client whose run streams the test can drop, and whose attaches can fail or overlap. */
class DroppingHelper {
  readonly attaches: number[] = [];
  unreachable = false;
  /** How many events before `afterSeq` an attach asks for again. */
  overlap = 0;
  #drop: (() => void) | null = null;

  wrap(client: HelperClient): HelperClient {
    const droppable = (run: RsyncRunHandle): RsyncRunHandle => {
      const dropped = Promise.withResolvers<never>();
      dropped.promise.catch(() => undefined);
      this.#drop = () => {
        run.detach();
        dropped.reject(new HelperUnavailable("The helper connection dropped."));
      };
      const iterator = run.events[Symbol.asyncIterator]();
      const result = Promise.race([run.result, dropped.promise]);
      result.catch(() => undefined);
      return {
        handle: run.handle,
        detach: () => {
          run.detach();
        },
        result,
        events: { [Symbol.asyncIterator]: () => ({ next: () => Promise.race([iterator.next(), dropped.promise]) }) },
      };
    };
    return {
      ...client,
      startRsync: async (args, options) => droppable(await client.startRsync(args, options)),
      attachRsync: async (args, options) => {
        const afterSeq = args.afterSeq ?? 0;
        this.attaches.push(afterSeq);
        if (this.unreachable) throw new HelperUnavailable("The helper cannot be reached (ECONNREFUSED).");
        return droppable(await client.attachRsync({ ...args, afterSeq: Math.max(0, afterSeq - this.overlap) }, options));
      },
    };
  }

  drop(): void {
    this.#drop?.();
  }
}

let harness: RunHarness;
let helper: DroppingHelper;
/** The backoff pauses asked for; each passes at once and moves the clock on by its length. */
let pauses: number[];

beforeEach(async () => {
  harness = await RunHarness.start();
  harness.addDisk("d1", "tank");
  helper = new DroppingHelper();
  pauses = [];
  harness.wrapHelper = (client) => helper.wrap(client);
  harness.timers = {
    ...systemTimers,
    setTimeout: (callback, milliseconds) => {
      if (milliseconds === RUN_LOG_BATCH_MS) return setTimeout(callback, milliseconds);
      pauses.push(milliseconds);
      return setTimeout(() => {
        harness.offsetMs += milliseconds;
        callback();
      }, 1);
    },
  };
  harness.holdCopies();
});

afterEach(async () => {
  await harness.close();
});

const copiedLines = (runId: string) =>
  harness.runs
    .log(runId, { limit: 1000, errorsOnly: false })
    .lines.filter((line) => line.kind === "copied")
    .map((line) => line.text);

describe("a dropped helper stream", () => {
  it("is attached again from the last seq taken in; an overlapping replay neither loses nor doubles a line", async () => {
    helper.overlap = 1;
    const { run } = await harness.runs.start(harness.addJob(), { trigger: "manual" });
    const published: string[] = [];
    harness.runs.onRunActivity(run.id, (activity) => {
      if (activity.type === "log" && activity.line.kind === "copied") published.push(activity.line.text);
    });
    const copy = await harness.copy();
    copy.copied("a", "b");
    await vi.waitFor(() => {
      expect(copiedLines(run.id)).toEqual(["a", "b"]);
    });

    helper.drop();
    copy.copied("c");
    await vi.waitFor(() => {
      expect(copiedLines(run.id)).toEqual(["a", "b", "c"]);
    });
    expect(harness.row(run.id).progressFiles).toBe(3);
    copy.finish({ stats: { filesTransferred: 3, bytesTransferred: 3, filesDeleted: 0 } });

    await expect(harness.ended(run.id)).resolves.toMatchObject({ status: "succeeded", filesCopied: 3 });
    expect(helper.attaches).toEqual([2]);
    expect(pauses).toEqual([500]);
    expect(published).toEqual(["a", "b", "c"]);
    expect(harness.disks.heldRuns()).toEqual([]);
  });

  it("fails the run as interrupted when the helper stays unreachable for 30 s, then unmounts and releases the lease", async () => {
    const { run } = await harness.runs.start(harness.addJob(), { trigger: "manual" });
    const copy = await harness.copy();
    copy.copied("a");
    await vi.waitFor(() => {
      expect(copiedLines(run.id)).toEqual(["a"]);
    });

    helper.unreachable = true;
    helper.drop();
    await expect(harness.ended(run.id)).resolves.toMatchObject({ status: "failed", error: { code: "interrupted" }, filesCopied: 1 });
    expect(pauses).toEqual([500, 1000, 2000, 4000, 5000, 5000, 5000, 5000]);
    expect(helper.attaches).toHaveLength(pauses.length);
    expect(harness.helper.fakes.smb.mountTable().size).toBe(0);
    expect(harness.disks.heldRuns()).toEqual([]);
    copy.finish();
  });

  it("stops retrying at shutdown and leaves the run for the next start", async () => {
    harness.timers = { ...systemTimers };
    const { run } = await harness.runs.start(harness.addJob(), { trigger: "manual" });
    const copy = await harness.copy();
    copy.copied("a");
    await vi.waitFor(() => {
      expect(copiedLines(run.id)).toEqual(["a"]);
    });

    helper.unreachable = true;
    helper.drop();
    await vi.waitFor(() => {
      expect(helper.attaches.length).toBeGreaterThan(0);
    });
    await harness.stop();
    expect(harness.row(run.id)).toMatchObject({ status: "running", step: "copying" });
    expect(harness.disks.heldRuns()).toEqual([]);
    copy.finish();
  });
});
