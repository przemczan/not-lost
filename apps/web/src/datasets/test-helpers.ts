import type { DatasetPropertiesResponse, DatasetSummary, PoolDetail, PropertySource } from "@notlost/contracts";
import { fireEvent, screen, within } from "@testing-library/react";
import { makePoolDetail, mockApi, noUnseen, signedIn } from "../../test/index.ts";

// Shared by the tests of Pool › Datasets and its dialogs: the Pool "tank" imported, and its datasets.

/**
 * A mounted filesystem of the pool "tank" by its full name, with no snapshots, no sync job copying into it, lz4 and no
 * quota.
 */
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

export type Answers = Parameters<typeof mockApi>[0];
export type Calls = ReturnType<typeof mockApi>;

export const noContent = () => new Response(null, { status: 204 });
export const refuse =
  (code: string, message = `Refused: ${code}.`) =>
  () =>
    Response.json({ code, message }, { status: 409 });
/** A property refusal about one property, as the error body names it. */
export const refuseProperty =
  (code: string, property: string, message = `Refused: ${code}.`) =>
  () =>
    Response.json({ code, message, property }, { status: 409 });

/** One property's reading: its value, where it comes from and what it would be if inherited. */
export function reading<Value>(value: Value, source: PropertySource, inheritedFrom: string | null = null, valueIfInherited: Value = value) {
  return { value, source, inheritedFrom, valueIfInherited };
}

/**
 * The properties of `tank/backups`: lz4 inherited from `tank`, a 4 TB quota set here, no reservation, mounted where
 * `tank` puts it, not read-only, and access time inherited from `tank`; no job copies into it.
 */
export function makeProperties(overrides: Partial<DatasetPropertiesResponse> = {}): DatasetPropertiesResponse {
  return {
    type: "filesystem",
    properties: {
      compression: reading("lz4", "inherited", "tank"),
      quotaBytes: reading<number | null>(4_000_000_000_000, "local", null, null),
      reservationBytes: reading<number | null>(null, "default"),
      mountpoint: reading<string | null>("/mnt/tank/backups", "inherited", "tank"),
      readOnly: reading(false, "default"),
      accessTime: reading(true, "inherited", "tank"),
    },
    compressionAlgorithms: ["lz4", "zstd", "gzip"],
    jobsCopyingInto: [],
    ...overrides,
  };
}

export const PROPERTIES_URL = "/api/pools/p1/datasets/properties";

export const imported = makePoolDetail({ state: "imported" });
export const browsed = makePoolDetail({
  state: "imported",
  leases: [{ id: "l1", kind: "browse", holderId: "b1", expiresAt: null, keepAwake: true }],
});

export const datasets: DatasetSummary[] = [
  makeDataset("tank", { usedBytes: 7_900_000_000_000, availableBytes: 2_700_000_000_000 }),
  makeDataset("tank/backups", { usedBytes: 3_100_000_000_000, availableBytes: 900_000_000_000, quotaBytes: 4_000_000_000_000 }),
  makeDataset("tank/backups/photos", { jobsCopyingInto: [{ id: "j1", name: "Photos" }] }),
  makeDataset("tank/pve", {
    mountpoint: null,
    jobsCopyingInto: [
      { id: "j2", name: "VMs" },
      { id: "j3", name: "Mail" },
    ],
  }),
  makeDataset("tank/pve/vm-101-disk-0", {
    type: "zvol",
    mountpoint: null,
    browsable: false,
    compression: "off",
    sizeBytes: 34_359_738_368,
    sparse: false,
  }),
];

export function serve(pool: PoolDetail = imported, list: DatasetSummary[] = datasets, extra: Answers = {}) {
  return mockApi({
    "GET /api/session": signedIn,
    "GET /api/notices/summary": noUnseen,
    "GET /api/pools/p1": () => Response.json(pool),
    "GET /api/pools/p1/datasets": () => Response.json({ datasets: list }),
    ...extra,
  });
}

export const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
export const posts = (calls: Calls, url: string) => calls.filter((call) => call.method === "POST" && call.url === url);
export const bodyOf = (calls: Calls, url: string, index = -1): unknown => JSON.parse(posts(calls, url).at(index)?.body ?? "null");
export const table = async () => within(await screen.findByRole("table", { name: "Datasets" }));

export async function openMenu(dataset: string) {
  fireEvent.click(await screen.findByRole("button", { name: `Actions for ${dataset}` }));
  return screen.findAllByRole("menuitem");
}

export async function choose(dataset: string, label: string) {
  await openMenu(dataset);
  fireEvent.click(screen.getByRole("menuitem", { name: label }));
}
