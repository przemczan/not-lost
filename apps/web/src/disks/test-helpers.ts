import type { DiskAddition, DiskDetail, DiskState, DiskSummary, UsbDiskListing } from "@notlost/contracts";
import { vi } from "vitest";

export function diskState(overrides: Partial<DiskState> = {}): DiskState {
  return {
    diskId: "d1",
    power: "asleep",
    poolImported: false,
    progress: null,
    problem: null,
    leases: [],
    candidates: [],
    space: null,
    ...overrides,
  };
}

/** A DiskDetail for tests: an asleep disk "Backup A"; `state` overrides merge into its state. */
export function makeDisk(overrides: Partial<Omit<DiskDetail, "state">> & { state?: Partial<DiskState> } = {}): DiskDetail {
  const { state, ...rest } = overrides;
  const id = rest.id ?? "d1";
  return {
    id,
    label: "Backup A",
    model: "WD Elements 2TB",
    poolName: "tank",
    poolGuid: "1234567890123456789",
    usbVendor: "1058",
    usbProduct: "2621",
    usbSerial: "WX12",
    fingerprint: "1058:2621:WX12",
    usbPort: "2-1",
    sizeBytes: 2_000_000_000_000,
    sleepWhenIdle: true,
    spinDownOnSleep: true,
    lastWokenAt: "2026-12-06T08:00:00.000Z",
    ...rest,
    state: diskState({ diskId: id, ...state }),
  };
}

export function summaryOf(disk: DiskDetail): DiskSummary {
  return { id: disk.id, label: disk.label, model: disk.model, poolName: disk.poolName, state: disk.state };
}

export function makeUsbDisk(overrides: Partial<UsbDiskListing> = {}): UsbDiskListing {
  return {
    busId: "2-1",
    vendor: "1058",
    product: "2621",
    serial: "WX12",
    model: "WD Elements 2TB",
    sizeBytes: 2_000_000_000_000,
    bound: false,
    addedAs: null,
    ...overrides,
  };
}

export function makeAddition(overrides: Partial<DiskAddition> = {}): DiskAddition {
  return {
    additionId: "a1",
    busId: "2-1",
    label: "Backup A",
    status: "running",
    step: "powering-on",
    diskId: null,
    poolName: null,
    poolGuid: null,
    refusal: null,
    ...overrides,
  };
}

/** A stand-in for the browser's EventSource that tests drive by hand. */
export class MockEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static instances: MockEventSource[] = [];
  readonly url: string;
  readyState: number = MockEventSource.CONNECTING;
  closed = false;
  private readonly listeners = new Map<string, Set<(event: Event) => void>>();

  constructor(url: string) {
    this.url = url;
    MockEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: (event: Event) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: (event: Event) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  close(): void {
    this.closed = true;
    this.readyState = MockEventSource.CLOSED;
  }

  open(): void {
    this.readyState = MockEventSource.OPEN;
    this.fire(new Event("open"));
  }

  /** The connection dropped; the browser reconnects by itself. */
  fail(): void {
    this.readyState = MockEventSource.CONNECTING;
    this.fire(new Event("error"));
  }

  /** The browser gave up, as on an HTTP error or a response that isn't an event stream: it won't reconnect. */
  giveUp(): void {
    this.readyState = MockEventSource.CLOSED;
    this.fire(new Event("error"));
  }

  /** Sends a named event, with `data` as its JSON. */
  emit(name: string, data: unknown): void {
    this.fire(new MessageEvent(name, { data: JSON.stringify(data) }));
  }

  private fire(event: Event): void {
    for (const listener of this.listeners.get(event.type) ?? []) listener(event);
  }

  /** The newest stream opened to this path (the query string aside), when the app has several open. */
  static at(path: string): MockEventSource {
    const source = MockEventSource.instances.findLast((item) => item.url.split("?")[0] === path);
    if (source === undefined) throw new Error(`No EventSource was opened to ${path}.`);
    return source;
  }

  static latest(): MockEventSource {
    const source = MockEventSource.instances.at(-1);
    if (source === undefined) throw new Error("No EventSource was opened.");
    return source;
  }
}

export function installEventSource(): void {
  MockEventSource.instances = [];
  vi.stubGlobal("EventSource", MockEventSource);
}
