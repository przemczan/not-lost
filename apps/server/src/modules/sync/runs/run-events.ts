import type { RunSummary } from "@notlost/contracts";
import type { RunActivity, RunEnded } from "../types.ts";
import type { RunLogger } from "./env.ts";

type Listener<Event> = (event: Event) => void;

/** The run streams' listeners. A listener that throws is logged and never stops a run. */
export class RunEvents {
  readonly #logger: RunLogger;
  readonly #changes = new Set<Listener<RunSummary>>();
  readonly #ended = new Set<Listener<RunEnded>>();
  readonly #activity = new Map<string, Set<Listener<RunActivity>>>();

  constructor(logger: RunLogger) {
    this.#logger = logger;
  }

  onChange(listener: Listener<RunSummary>): () => void {
    this.#changes.add(listener);
    return () => this.#changes.delete(listener);
  }

  onEnded(listener: Listener<RunEnded>): () => void {
    this.#ended.add(listener);
    return () => this.#ended.delete(listener);
  }

  onActivity(runId: string, listener: Listener<RunActivity>): () => void {
    const listeners = this.#activity.get(runId) ?? new Set();
    listeners.add(listener);
    this.#activity.set(runId, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0 && this.#activity.get(runId) === listeners) this.#activity.delete(runId);
    };
  }

  change(run: RunSummary): void {
    this.#notify(this.#changes, run);
  }

  ended(event: RunEnded): void {
    this.#notify(this.#ended, event);
  }

  activity(runId: string, activity: RunActivity): void {
    const listeners = this.#activity.get(runId);
    if (listeners !== undefined) this.#notify(listeners, activity);
  }

  #notify<Event>(listeners: ReadonlySet<Listener<Event>>, event: Event): void {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch (error) {
        this.#logger.error({ err: error }, "A run listener failed");
      }
    }
  }
}
