import { CommandNotFound } from "@notlost/host";
import { describe, expect, it, vi } from "vitest";
import type { RunEvent } from "../types.ts";
import { controllableRun } from "../testing/controllableRun.ts";
import { RunRegistry } from "./registry.ts";

const info = (onEnd: () => void = () => {}) => ({ pool: "tank", destinationPath: "a", dryRun: false, onEnd });
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const collect = async (iterable: AsyncIterable<RunEvent>) => {
  const seen: RunEvent[] = [];
  for await (const event of iterable) seen.push(event);
  return seen;
};
const texts = (events: RunEvent[]) => events.map((entry) => (entry.event.type === "log" ? entry.event.text : "?"));

describe("RunRegistry", () => {
  it("numbers events from 1, keeps them and records the result", async () => {
    const registry = new RunRegistry();
    const control = controllableRun();
    const managed = registry.start(info(), control.run);
    control.emit("a");
    control.emit("b");
    control.finish();
    const result = await managed.result;
    expect(result).toMatchObject({ exitCode: 0, cancelled: false, failure: null });
    const replay = await collect(managed.events(0, new AbortController().signal));
    expect(replay.map((entry) => entry.seq)).toEqual([1, 2]);
    expect(texts(await collect(managed.events(1, new AbortController().signal)))).toEqual(["b"]);
    expect(registry.list()[0]).toMatchObject({ state: "finished", lastSeq: 2, result });
  });

  it("gives a reattached consumer no gap and no duplicate while events keep arriving", async () => {
    const registry = new RunRegistry();
    const control = controllableRun();
    const managed = registry.start(info(), control.run);
    for (let index = 1; index <= 5; index++) control.emit(`e${index}`);
    await tick();

    const first = new AbortController();
    const firstSeen: RunEvent[] = [];
    const firstDone = (async () => {
      for await (const event of managed.events(0, first.signal)) {
        firstSeen.push(event);
        if (firstSeen.length === 3) first.abort();
      }
    })();
    await firstDone;
    expect(firstSeen.map((entry) => entry.seq)).toEqual([1, 2, 3]);

    const second = collect(managed.events(3, new AbortController().signal));
    control.emit("e6");
    await tick();
    for (let index = 7; index <= 12; index++) control.emit(`e${index}`);
    control.finish();
    const secondSeen = await second;
    expect([...firstSeen, ...secondSeen].map((entry) => entry.seq)).toEqual(Array.from({ length: 12 }, (_, index) => index + 1));
    expect(registry.get(managed.handle)).toBe(managed);
  });

  it("ends a consumer on abort without touching the run", async () => {
    const registry = new RunRegistry();
    const control = controllableRun();
    const managed = registry.start(info(), control.run);
    const controller = new AbortController();
    const consumer = collect(managed.events(0, controller.signal));
    await tick();
    controller.abort();
    expect(await consumer).toEqual([]);
    expect(registry.activeCount()).toBe(1);
    expect(control.cancelCalls()).toBe(0);
  });

  it("is not slowed by a run nobody reads", async () => {
    const registry = new RunRegistry({ bufferSize: 3 });
    const control = controllableRun();
    const managed = registry.start(info(), control.run);
    for (let index = 1; index <= 10; index++) control.emit(`e${index}`);
    control.finish();
    await managed.result;
    expect(registry.list()[0]?.lastSeq).toBe(10);
  });

  it("keeps only the newest bufferSize events and starts a late consumer at the oldest kept", async () => {
    const registry = new RunRegistry({ bufferSize: 3 });
    const control = controllableRun();
    const managed = registry.start(info(), control.run);
    for (let index = 1; index <= 10; index++) control.emit(`e${index}`);
    control.finish();
    await managed.result;
    const seen = await collect(managed.events(2, new AbortController().signal));
    expect(seen.map((entry) => entry.seq)).toEqual([8, 9, 10]);
    expect(texts(await collect(managed.events(9, new AbortController().signal)))).toEqual(["e10"]);
  });

  it("records a rejected result as a failure and calls onEnd once", async () => {
    const registry = new RunRegistry();
    const onEnd = vi.fn<() => void>();
    const control = controllableRun();
    const managed = registry.start(info(onEnd), control.run);
    control.fail(new CommandNotFound("rsync"));
    expect(await managed.result).toEqual({
      exitCode: null,
      cancelled: false,
      stats: null,
      failure: { code: "CommandFailed", message: "Command not found: rsync" },
    });
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(registry.activeCount()).toBe(0);
  });

  it("cancels a running run only, and cancelAll cancels every running run", async () => {
    const registry = new RunRegistry();
    const one = controllableRun();
    const two = controllableRun();
    const done = controllableRun();
    const first = registry.start(info(), one.run);
    registry.start(info(), two.run);
    const finished = registry.start(info(), done.run);
    done.finish();
    await finished.result;
    expect(registry.cancel("nope")).toBe(false);
    expect(registry.cancel(finished.handle)).toBe(false);
    expect(done.cancelCalls()).toBe(0);
    expect(registry.cancel(first.handle)).toBe(true);
    expect((await first.result).cancelled).toBe(true);
    registry.cancelAll();
    expect(two.cancelCalls()).toBe(1);
    await tick();
    expect(registry.activeCount()).toBe(0);
  });

  it("lists newest first", async () => {
    const registry = new RunRegistry();
    const first = registry.start(info(), controllableRun().run);
    const second = registry.start(info(), controllableRun().run);
    expect(registry.list().map((summary) => summary.handle)).toEqual([second.handle, first.handle]);
    expect(registry.list()[0]).toMatchObject({ state: "running", finishedAt: null, result: null, lastSeq: 0 });
  });

  it("drops finished runs after the retention and keeps running ones", async () => {
    let now = new Date("2026-01-01T00:00:00.000Z");
    const registry = new RunRegistry({ clock: () => now });
    const old = controllableRun();
    const finished = registry.start(info(), old.run);
    const running = registry.start(info(), controllableRun().run);
    old.finish();
    await finished.result;
    now = new Date(now.getTime() + 24 * 60 * 60 * 1000 - 1);
    expect(registry.get(finished.handle)).toBeDefined();
    now = new Date(now.getTime() + 1);
    expect(registry.get(finished.handle)).toBeUndefined();
    expect(registry.get(running.handle)).toBeDefined();
    expect(registry.list()).toHaveLength(1);
  });

  it("keeps at most 100 finished runs, dropping the oldest, and never a running one", async () => {
    const registry = new RunRegistry();
    const running = registry.start(info(), controllableRun().run);
    const handles: string[] = [];
    for (let index = 0; index < 101; index++) {
      const control = controllableRun();
      const managed = registry.start(info(), control.run);
      control.finish();
      await managed.result;
      handles.push(managed.handle);
    }
    const listed = registry.list().map((summary) => summary.handle);
    expect(listed).toHaveLength(101);
    expect(listed).not.toContain(handles[0]);
    expect(listed).toContain(handles[1]);
    expect(listed).toContain(running.handle);
  });
});
