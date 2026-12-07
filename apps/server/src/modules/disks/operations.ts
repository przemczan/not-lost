import type { WakeStep } from "@notlost/contracts";
import type { Clock } from "../../clock.ts";
import type { HelperClient } from "../../helper/index.ts";
import type { DiskTimings } from "./timings.ts";

/** What a wake or a sleep needs besides the disk it works on. */
export interface OperationEnv {
  readonly helper: HelperClient;
  readonly clock: Clock;
  readonly timings: DiskTimings;
  readonly delay: (milliseconds: number) => Promise<void>;
  /** Wraps a helper call that changes the host: it is tried again while the helper says `Busy`. */
  readonly mutate: <T>(call: () => Promise<T>) => Promise<T>;
}

export interface WakeEnv extends OperationEnv {
  /** Tells which step the wake is at. */
  readonly step: (step: WakeStep) => void;
}
