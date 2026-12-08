import type { DiskList, PoolDetail } from "@notlost/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { additionQueryKey, diskQueryKey, disksQueryKey, poolQueryKey, usePollInterval, DiskConnectionContext } from "./disk-queries.ts";
import { preparationQueryKey } from "./prepare/prepare-queries.ts";
import {
  installEventSource,
  makeAddition,
  makeDisk,
  makePool,
  makePoolDetail,
  makePreparation,
  MockEventSource,
  summaryOf,
} from "./test-helpers.ts";
import { RECONNECT_MS, useDiskEvents } from "./use-disk-events.ts";

function setup() {
  const queryClient = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: queryClient }, children);
  const hook = renderHook(
    () => {
      const connection = useDiskEvents();
      return { connection };
    },
    { wrapper },
  );
  return { queryClient, ...hook };
}

describe("useDiskEvents", () => {
  beforeEach(installEventSource);
  afterEach(() => vi.useRealTimers());

  it("opens the disk event stream and closes it on unmount", () => {
    const { unmount } = setup();
    expect(MockEventSource.latest().url).toBe("/api/disks/events");
    unmount();
    expect(MockEventSource.latest().closed).toBe(true);
  });

  it("writes a disk.state into the list and the detail", () => {
    const { queryClient } = setup();
    const old = makeDisk({ id: "d1", label: "Old" });
    queryClient.setQueryData<DiskList>(disksQueryKey, { disks: [summaryOf(old), summaryOf(makeDisk({ id: "d2", label: "Other" }))] });

    const fresh = makeDisk({ id: "d1", label: "New", state: { power: "awake", poolImported: true } });
    act(() => MockEventSource.latest().emit("disk.state", { type: "disk.state", disk: fresh }));

    expect(queryClient.getQueryData(diskQueryKey("d1"))).toEqual(fresh);
    expect(queryClient.getQueryData<DiskList>(disksQueryKey)?.disks.map((disk) => [disk.id, disk.label, disk.state.power])).toEqual([
      ["d1", "New", "awake"],
      ["d2", "Other", "asleep"],
    ]);
  });

  it("asks for an open Pool again once its state changes, so Destroy pool follows a wake", () => {
    const { queryClient } = setup();
    const stale = makePoolDetail({ destroy: { blocked: "asleep", jobCount: 0, disksForgotten: [] } });
    queryClient.setQueryData<PoolDetail>(poolQueryKey("p1"), stale);

    const asleep = makeDisk({ id: "d1", pools: [makePool({ state: "not-imported" })] });
    act(() => MockEventSource.latest().emit("disk.state", { type: "disk.state", disk: asleep }));
    expect(queryClient.getQueryState(poolQueryKey("p1"))?.isInvalidated).toBe(false);

    const awake = makeDisk({ id: "d1", state: { power: "awake", poolImported: true }, pools: [makePool({ state: "imported" })] });
    act(() => MockEventSource.latest().emit("disk.state", { type: "disk.state", disk: awake }));
    expect(queryClient.getQueryData<PoolDetail>(poolQueryKey("p1"))?.state).toBe("imported");
    expect(queryClient.getQueryState(poolQueryKey("p1"))?.isInvalidated).toBe(true);
  });

  it("adds a disk it has not seen to the list", () => {
    const { queryClient } = setup();
    queryClient.setQueryData<DiskList>(disksQueryKey, { disks: [] });
    act(() => MockEventSource.latest().emit("disk.state", { type: "disk.state", disk: makeDisk({ id: "d5" }) }));
    expect(queryClient.getQueryData<DiskList>(disksQueryKey)?.disks.map((disk) => disk.id)).toEqual(["d5"]);
  });

  it("writes a disk.preparation into its query", () => {
    const { queryClient } = setup();
    const preparation = makePreparation({ step: "partitions", beingPrepared: true });
    act(() => MockEventSource.latest().emit("disk.preparation", { type: "disk.preparation", preparation }));
    expect(queryClient.getQueryData(preparationQueryKey("2-1"))).toEqual(preparation);
  });

  it("writes a disk.addition into its query", () => {
    const { queryClient } = setup();
    const addition = makeAddition({ step: "finding-pool" });
    act(() => MockEventSource.latest().emit("disk.addition", { type: "disk.addition", addition }));
    expect(queryClient.getQueryData(additionQueryKey("a1"))).toEqual(addition);
  });

  it("ignores events that don't match the contract", () => {
    const { queryClient } = setup();
    act(() => MockEventSource.latest().emit("disk.state", { type: "disk.state", disk: { id: "d1" } }));
    expect(queryClient.getQueryData(diskQueryKey("d1"))).toBeUndefined();
  });

  it("polls while the stream is down and stops when it is open", async () => {
    const { result } = setup();
    const poll = renderHook(() => usePollInterval(), {
      wrapper: ({ children }) => createElement(DiskConnectionContext, { value: result.current.connection }, children),
    });
    expect(result.current.connection).toBe("connecting");

    act(() => MockEventSource.latest().fail());
    await waitFor(() => expect(result.current.connection).toBe("down"));
    poll.rerender();
    expect(poll.result.current).toBe(5000);

    act(() => MockEventSource.latest().open());
    await waitFor(() => expect(result.current.connection).toBe("open"));
    poll.rerender();
    expect(poll.result.current).toBe(false);
  });

  it("leaves a dropped stream to the browser, which reconnects by itself", () => {
    vi.useFakeTimers();
    setup();
    act(() => MockEventSource.latest().fail());
    act(() => {
      vi.advanceTimersByTime(RECONNECT_MS * 2);
    });
    expect(MockEventSource.instances).toHaveLength(1);
    expect(MockEventSource.latest().closed).toBe(false);
  });

  it("opens the stream again while the browser has given up on it, and polls meanwhile", () => {
    vi.useFakeTimers();
    const { result } = setup();
    const first = MockEventSource.latest();

    act(() => first.giveUp());
    expect(result.current.connection).toBe("down");
    expect(first.closed).toBe(true);
    act(() => {
      vi.advanceTimersByTime(RECONNECT_MS - 1);
    });
    expect(MockEventSource.instances).toHaveLength(1);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(MockEventSource.instances).toHaveLength(2);
    expect(MockEventSource.latest().url).toBe("/api/disks/events");

    act(() => MockEventSource.latest().giveUp());
    act(() => {
      vi.advanceTimersByTime(RECONNECT_MS);
    });
    expect(MockEventSource.instances).toHaveLength(3);
    expect(result.current.connection).toBe("down");

    act(() => MockEventSource.latest().open());
    expect(result.current.connection).toBe("open");
    act(() => {
      vi.advanceTimersByTime(RECONNECT_MS * 2);
    });
    expect(MockEventSource.instances).toHaveLength(3);
  });

  it("stops trying again on unmount", () => {
    vi.useFakeTimers();
    const { unmount } = setup();
    act(() => MockEventSource.latest().giveUp());
    unmount();
    act(() => {
      vi.advanceTimersByTime(RECONNECT_MS * 2);
    });
    expect(MockEventSource.instances).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
