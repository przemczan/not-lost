import type { BrowseEntry, DatasetSummary, FileListingPage, RunSummary } from "@notlost/contracts";

/** A BrowseEntry for tests: a readable file "notes.txt". */
export function makeEntry(overrides: Partial<BrowseEntry> = {}): BrowseEntry {
  const name = overrides.name ?? "notes.txt";
  return {
    name,
    displayName: name,
    type: "file",
    sizeBytes: 2_400,
    modifiedAt: "2026-12-01T09:30:00.000Z",
    downloadable: true,
    ...overrides,
  };
}

export const makeFolder = (name: string, overrides: Partial<BrowseEntry> = {}) =>
  makeEntry({ name, type: "directory", sizeBytes: null, downloadable: false, reason: "not-a-file", ...overrides });

/** One page of the whole disk's live root, holding `entries`. */
export function makeListing(entries: BrowseEntry[] = [], overrides: Partial<FileListingPage> = {}): FileListingPage {
  return {
    scope: { dataset: null },
    view: {},
    path: "",
    entries,
    page: 1,
    pageCount: 1,
    total: entries.length,
    truncated: false,
    notInSnapshot: false,
    inSnapshotBelow: [],
    ...overrides,
  };
}

/** A mounted filesystem of the pool "tank" by its full name, mounted where its name says, with no snapshots. */
export function makeDataset(name: string, overrides: Partial<DatasetSummary> = {}): DatasetSummary {
  const path = name.includes("/") ? name.slice(name.indexOf("/") + 1) : "";
  return {
    name,
    path,
    type: "filesystem",
    mountpoint: path === "" ? "/mnt/tank" : `/mnt/tank/${path}`,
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

/** The run "r1" of job Photos, copying to disk d1. */
export function makeRunningRun(): RunSummary {
  return {
    id: "r1",
    jobId: "j1",
    jobName: "Photos",
    poolId: "p1",
    poolName: "tank",
    diskLabel: "Backup A",
    diskIds: ["d1"],
    trigger: "manual",
    dryRun: false,
    keepAwake: false,
    scheduledFor: null,
    status: "running",
    step: "copying",
    queuedAt: "2026-12-07T10:00:00.000Z",
    startedAt: "2026-12-07T10:00:05.000Z",
    endedAt: null,
    filesCopied: null,
    bytesCopied: null,
    filesDeleted: null,
    error: null,
    skipReason: null,
    warning: null,
    progress: null,
    notice: false,
  };
}
