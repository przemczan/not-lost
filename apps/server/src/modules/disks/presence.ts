import type { HelperResult } from "@notlost/contracts";
import type { HelperClient } from "../../helper/index.ts";
import type { UsbDevice } from "./recognition.ts";

export type ImportedPool = HelperResult<"pool.listImported">["pools"][number];

/** What the host showed at the last pass that reached the helper. */
export interface PresenceSnapshot {
  readonly devices: readonly UsbDevice[];
  readonly imported: readonly ImportedPool[];
}

/** The Pool with this GUID, when the snapshot lists it imported: a Pool is recognised by its GUID, never its name. */
export function importedPool(snapshot: PresenceSnapshot | null, guid: string): ImportedPool | undefined {
  return snapshot?.imported.find((pool) => pool.guid === guid);
}

/**
 * Looks at the host every few seconds through `usb.list` and `pool.listImported`. It never asks for the
 * importable pools: that scan can spin disks up (devices 0002). A pass that fails keeps the last snapshot and only
 * marks the helper unreachable; nothing is saved from it.
 */
export class PresenceTracker {
  readonly #helper: HelperClient;
  readonly #intervalMs: number;
  readonly #onPass: () => void;
  #snapshot: PresenceSnapshot | null = null;
  #helperAvailable = true;
  #timer: ReturnType<typeof setInterval> | undefined;
  #running: Promise<void> | undefined;
  #queued: Promise<void> | undefined;

  constructor(helper: HelperClient, intervalMs: number, onPass: () => void) {
    this.#helper = helper;
    this.#intervalMs = intervalMs;
    this.#onPass = onPass;
  }

  get snapshot(): PresenceSnapshot | null {
    return this.#snapshot;
  }

  get helperAvailable(): boolean {
    return this.#helperAvailable;
  }

  /** Runs the first pass and then one every interval; resolves after the first. */
  start(): Promise<void> {
    this.#timer = setInterval(() => {
      // A pass still running is as fresh as the poll needs.
      if (this.#running !== undefined) return;
      // A failed pass is already the helper being unavailable; a bug in a listener must not end the process.
      this.#startPass().catch(() => undefined);
    }, this.#intervalMs);
    // The poll alone never keeps the process alive.
    this.#timer.unref();
    return this.refresh();
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  /**
   * A pass that starts after this call, so it sees what an operation just did; a pass already running may have read
   * the host before that. Callers share the one pass queued behind it, so they never pile up on the helper.
   */
  refresh(): Promise<void> {
    if (this.#running === undefined) return this.#startPass();
    const startNext = (): Promise<void> => {
      this.#queued = undefined;
      return this.#startPass();
    };
    this.#queued ??= this.#running.then(startNext, startNext);
    return this.#queued;
  }

  #startPass(): Promise<void> {
    const running = this.#pass().finally(() => {
      this.#running = undefined;
    });
    this.#running = running;
    return running;
  }

  async #pass(): Promise<void> {
    try {
      const [{ devices }, { pools }] = await Promise.all([this.#helper.call("usb.list", {}), this.#helper.call("pool.listImported", {})]);
      this.#snapshot = { devices, imported: pools };
      this.#helperAvailable = true;
    } catch {
      this.#helperAvailable = false;
    }
    this.#onPass();
  }
}
