import type {
  AdditionStep,
  DiskLease,
  DiskProblemCode,
  DiskState,
  LeaseKind,
  PoolMember,
  PowerState,
  SleepStep,
  WakeStep,
} from "@notlost/contracts";

export const powerLabels: Record<PowerState, string> = {
  asleep: "Asleep",
  waking: "Waking",
  awake: "Awake",
  "going-to-sleep": "Going to sleep",
  "not-found": "Not found",
};

export const problemLabels: Record<DiskProblemCode, string> = {
  "not-ready": "Disk not ready",
  "pool-in-use-elsewhere": "Pool in use by another system",
  "export-failed": "Export failed",
  "which-disk": "Which disk",
  "not-found": "Not found",
  locked: "Locked",
  "helper-unavailable": "Helper not available",
  failed: "Failed",
  "may-be-spinning": "May still be spinning",
  "unsupported-layout": "Unsupported layout",
  "pool-degraded": "Degraded",
  "pool-incomplete": "Incomplete",
  "stale-mirror-disk": "Stale disk",
  "unknown-member": "Unknown disk",
};

export const wakeStepLabels: Record<WakeStep, string> = {
  finding: "Finding the disk",
  "powering-on": "Powering on",
  "waiting-for-pool": "Waiting for the pool",
  importing: "Importing the pool",
  mounting: "Mounting the datasets",
};

export const wakeSteps: readonly WakeStep[] = ["finding", "powering-on", "waiting-for-pool", "importing", "mounting"];

export const sleepStepLabels: Record<SleepStep, string> = {
  unmounting: "Unmounting the datasets",
  exporting: "Exporting the pool",
  "spinning-down": "Spinning the disk down",
  "powering-down": "Powering the disk down",
};

export const sleepSteps: readonly SleepStep[] = ["unmounting", "exporting", "spinning-down", "powering-down"];

export const additionStepLabels: Record<AdditionStep, string> = {
  "powering-on": "Waking the disk",
  "waiting-for-pool": "Waiting for the pools",
  "finding-pool": "Finding the pools",
};

export const additionSteps: readonly AdditionStep[] = ["powering-on", "waiting-for-pool", "finding-pool"];

/** Where a Pool is on a Disk: "Whole disk" or "Partition 2"; null while it isn't known. */
export function partitionLabel(member: Pick<PoolMember, "wholeDisk" | "partitionNumber">): string | null {
  if (member.wholeDisk === true) return "Whole disk";
  return member.partitionNumber === null ? null : `Partition ${member.partitionNumber}`;
}

export const leaseLabels: Record<LeaseKind, string> = {
  run: "A run",
  browse: "Browsing files",
  hand: "Woken by hand",
  restart: "Server restarted",
  upkeep: "Scrubbing",
};

/** What a lease is, as What keeps it awake lists it: an `upkeep` lease is a scrub or a resilver, by its holder. */
export function leaseLabel(lease: Pick<DiskLease, "kind" | "holderId">): string {
  if (lease.kind === "upkeep" && lease.holderId === "resilver") return "Resilvering";
  return leaseLabels[lease.kind];
}

export type BadgeTone = "neutral" | "success" | "warning" | "danger" | "info";

export interface StateBadgeContent {
  label: string;
  tone: BadgeTone;
  /** A line beside the badge, such as "Pool not imported". */
  note: string | null;
}

const problemTones: Record<DiskProblemCode, BadgeTone> = {
  "not-ready": "warning",
  "pool-in-use-elsewhere": "danger",
  "export-failed": "warning",
  "which-disk": "warning",
  "not-found": "danger",
  locked: "info",
  "helper-unavailable": "danger",
  failed: "danger",
  "may-be-spinning": "warning",
  "unsupported-layout": "danger",
  "pool-degraded": "warning",
  "pool-incomplete": "warning",
  "stale-mirror-disk": "danger",
  "unknown-member": "danger",
};

const powerTones: Record<PowerState, BadgeTone> = {
  asleep: "neutral",
  waking: "info",
  awake: "success",
  "going-to-sleep": "info",
  "not-found": "danger",
};

/** What the State badge of a disk says: its problem when it has one, else its power state. */
export function stateBadge(state: DiskState): StateBadgeContent {
  if (state.problem !== null) return { label: problemLabels[state.problem.code], tone: problemTones[state.problem.code], note: null };
  return {
    label: powerLabels[state.power],
    tone: powerTones[state.power],
    note: state.power === "awake" && !state.poolImported ? "Pool not imported" : null,
  };
}

/** "until 7 Dec 2026, 14:05" or "while it runs"; the caller formats the time. */
export function leaseUntil(lease: DiskLease, format: (value: string) => string): string {
  return lease.expiresAt === null ? "while it runs" : `until ${format(lease.expiresAt)}`;
}
