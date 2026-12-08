import type { LeaseId } from "../../disks/index.ts";

/** Where a run is, for Cancel. `unmounting` and `hooks` come after the copy, so a Cancel there no longer stops it. */
export type RunPhase = "queued" | "waking" | "mounting" | "copying" | "unmounting" | "hooks" | "finishing";

/** A queued or running run this server works on: its lease and how to stop it. Memory only; the row is the truth. */
export class ActiveRun {
  readonly id: string;
  readonly poolId: string;
  readonly leaseId: LeaseId;
  phase: RunPhase;
  cancelRequested = false;
  /** The helper's run, once the copy started. */
  handle: string | null = null;
  readonly #stop = new AbortController();
  readonly #afterRun = new AbortController();

  constructor(id: string, poolId: string, leaseId: LeaseId, phase: RunPhase = "queued") {
    this.id = id;
    this.poolId = poolId;
    this.leaseId = leaseId;
    this.phase = phase;
  }

  /** Aborts the wait for the Pool. */
  get stopSignal(): AbortSignal {
    return this.#stop.signal;
  }

  /** The after-run hooks' signal. */
  get afterRunSignal(): AbortSignal {
    return this.#afterRun.signal;
  }

  requestCancel(): void {
    this.cancelRequested = true;
    this.#stop.abort();
    this.#afterRun.abort();
  }

  /** The server shuts down: stop waiting and abort the hooks, without cancelling anything. */
  shutDown(): void {
    this.#stop.abort();
    this.#afterRun.abort();
  }
}
