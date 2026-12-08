import type { DatasetSummary, PoolDetail } from "@notlost/contracts";
import { fireEvent, screen, within } from "@testing-library/react";
import { makePoolDetail, mockApi, noUnseen, signedIn } from "../../test/index.ts";

// Shared by the tests of Pool › Zvols: the Pool "tank" imported, its filesystems and two zvols, one of them thin.

export const GIB = 1024 ** 3;

/** A mounted filesystem of the pool "tank" by its full name, lz4, no quota, no snapshots or jobs. */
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

/** A 32 GiB zvol, not thin. */
export function makeZvol(name: string, overrides: Partial<DatasetSummary> = {}): DatasetSummary {
  return makeDataset(name, { type: "zvol", mountpoint: null, browsable: false, sizeBytes: 32 * GIB, sparse: false, ...overrides });
}

export const filesystems: DatasetSummary[] = [makeDataset("tank"), makeDataset("tank/backups"), makeDataset("tank/pve")];

/** `tank/pve/vm-101-disk-0`, 32 GiB, and `tank/vm-102-disk-0`, 100 GiB thin and read-only, with zstd. */
export const withZvols: DatasetSummary[] = [
  ...filesystems,
  makeZvol("tank/pve/vm-101-disk-0", { usedBytes: 12_000_000_000, compression: "off" }),
  makeZvol("tank/vm-102-disk-0", { sizeBytes: 100 * GIB, sparse: true, readOnly: true, compression: "zstd", usedBytes: 1_500_000_000 }),
];

export const ZVOLS_URL = "/api/pools/p1/zvols";
export const RESIZE_URL = "/api/pools/p1/zvols/resize";
export const DESTROY_URL = "/api/pools/p1/zvols/destroy";

export const imported = makePoolDetail({ state: "imported" });
export const browsed = makePoolDetail({
  state: "imported",
  leases: [{ id: "l1", kind: "browse", holderId: "b1", expiresAt: null, keepAwake: true }],
});

export type Answers = Parameters<typeof mockApi>[0];
export type Calls = ReturnType<typeof mockApi>;

export const noContent = () => new Response(null, { status: 204 });
export const refuse =
  (code: string, message = `Refused: ${code}.`) =>
  () =>
    Response.json({ code, message }, { status: 409 });
export const failed = (message: string) => () => Response.json({ code: "zfs-failed", message }, { status: 502 });

export function serve(pool: PoolDetail = imported, list: DatasetSummary[] = withZvols, extra: Answers = {}) {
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
export const zvolTable = async () => within(await screen.findByRole("table", { name: "Zvols" }));

export async function openMenu(zvol: string) {
  fireEvent.click(await screen.findByRole("button", { name: `Actions for ${zvol}` }));
  return screen.findAllByRole("menuitem");
}

export async function choose(zvol: string, label: string) {
  await openMenu(zvol);
  fireEvent.click(screen.getByRole("menuitem", { name: label }));
}
