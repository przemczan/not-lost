import type { DatasetSummary, RemovalPreview, RetentionPolicy, RetentionSettings, SnapshotSummary } from "@notlost/contracts";

/** A SnapshotSummary for tests: an automatic snapshot on the root dataset `tank` that can be removed and protected. */
export function makeSnapshot(overrides: Partial<SnapshotSummary> = {}): SnapshotSummary {
  return {
    name: "notlost-auto-20261207T100000Z",
    datasets: ["tank"],
    label: null,
    kind: "automatic",
    createdAt: "2026-12-07T10:00:00.000Z",
    usedBytes: 1_200_000_000,
    referencedBytes: 800_000_000_000,
    protection: "none",
    beingViewed: false,
    actions: ["remove", "protect"],
    ...overrides,
  };
}

/** A DatasetSummary for tests: a mounted filesystem of pool `tank` using the Pool's retention. */
export function makeDataset(name: string, overrides: Partial<DatasetSummary> = {}): DatasetSummary {
  const slash = name.indexOf("/");
  return {
    name,
    path: slash === -1 ? "" : name.slice(slash + 1),
    type: "filesystem",
    mountpoint: `/mnt/${name}`,
    browsable: true,
    snapshotCount: 0,
    retention: { source: "pool", from: null, policy: { days: 7, weeks: 4, months: 6, years: 0 } },
    jobs: [],
    usedBytes: 0,
    availableBytes: 0,
    jobsCopyingInto: [],
    compression: "lz4",
    quotaBytes: null,
    readOnly: false,
    sizeBytes: null,
    sparse: null,
    ...overrides,
  };
}

export function makeRemovalPreview(overrides: Partial<RemovalPreview> = {}): RemovalPreview {
  return { removable: [], refused: [], others: [], totalReclaimBytes: 0, ...overrides };
}

/** The answer of the retention routes: the Pool's policy, and the datasets' own by path. */
export function retentionSettings(disk: Partial<RetentionPolicy> = {}, datasets: RetentionSettings["datasets"] = []): RetentionSettings {
  return { disk: { days: 7, weeks: 4, months: 6, years: 0, ...disk }, datasets };
}

export const retention =
  (disk: Partial<RetentionPolicy> = {}, datasets: RetentionSettings["datasets"] = []) =>
  () =>
    Response.json(retentionSettings(disk, datasets));
