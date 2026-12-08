import { describe, expect, it } from "vitest";
import type { PoolDataset } from "./listing.ts";
import { resolveJobTarget } from "./target.ts";

/** A mounted filesystem at `/<name>` unless told otherwise. */
const dataset = (name: string, overrides: Partial<PoolDataset> = {}): PoolDataset => ({
  name,
  type: "filesystem",
  mounted: true,
  mountpoint: `/${name}`,
  canMount: "on",
  encrypted: false,
  usedBytes: 0,
  availableBytes: 0,
  compression: "lz4",
  quotaBytes: null,
  sizeBytes: null,
  sparse: null,
  readOnly: false,
  ...overrides,
});

describe("a job's snapshot target", () => {
  it("is the deepest mounted dataset holding the destination", () => {
    const datasets = [dataset("tank"), dataset("tank/backups"), dataset("tank/backups/photos"), dataset("tank/music")];
    expect(resolveJobTarget(datasets, "tank", "backups/photos/2026")).toEqual({ dataset: "tank/backups/photos", source: "job" });
    expect(resolveJobTarget(datasets, "tank", "backups/photos")).toEqual({ dataset: "tank/backups/photos", source: "job" });
    expect(resolveJobTarget(datasets, "tank", "backups/docs")).toEqual({ dataset: "tank/backups", source: "job" });
  });

  it("is the root dataset for a destination in the root's own folders", () => {
    expect(resolveJobTarget([dataset("tank"), dataset("tank/backups")], "tank", "photos/2026")).toEqual({ dataset: "tank", source: "job" });
  });

  it("compares by path parts, never as a text prefix", () => {
    const datasets = [dataset("tank"), dataset("tank/data")];
    expect(resolveJobTarget(datasets, "tank", "database/x")).toEqual({ dataset: "tank", source: "job" });
    expect(resolveJobTarget([...datasets, dataset("tank/database")], "tank", "data/x")).toEqual({ dataset: "tank/data", source: "job" });
  });

  it("follows mountpoints, not dataset names", () => {
    const datasets = [dataset("tank", { mountpoint: "/mnt/tank" }), dataset("tank/media", { mountpoint: "/mnt/tank/backups/media" })];
    expect(resolveJobTarget(datasets, "tank", "backups/media/a")).toEqual({ dataset: "tank/media", source: "job" });
  });

  it("passes over a dataset that isn't mounted, has canmount=off or no mountpoint, and a volume", () => {
    const datasets = [
      dataset("tank"),
      dataset("tank/a"),
      dataset("tank/a/off", { canMount: "off", mounted: false }),
      dataset("tank/a/unmounted", { mounted: false }),
      dataset("tank/a/legacy", { mountpoint: null }),
      dataset("tank/a/vol", { type: "zvol", mountpoint: null, canMount: null, mounted: false }),
    ];
    for (const below of ["off", "unmounted", "legacy", "vol"]) {
      expect(resolveJobTarget(datasets, "tank", `a/${below}/x`)).toEqual({ dataset: "tank/a", source: "job" });
    }
  });

  it("uses the root's mountpoint even when the root itself holds nothing", () => {
    const datasets = [dataset("tank", { canMount: "off", mounted: false }), dataset("tank/backups")];
    expect(resolveJobTarget(datasets, "tank", "backups/x")).toEqual({ dataset: "tank/backups", source: "job" });
  });

  it("is none when no mounted dataset holds the destination", () => {
    expect(resolveJobTarget([dataset("tank", { canMount: "off", mounted: false }), dataset("tank/backups")], "tank", "photos")).toBeNull();
    expect(resolveJobTarget([dataset("tank", { mountpoint: null })], "tank", "photos")).toBeNull();
    expect(resolveJobTarget([dataset("tank/backups")], "tank", "backups/x")).toBeNull();
  });
});
