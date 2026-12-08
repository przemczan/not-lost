import { browseEntrySchema } from "@notlost/contracts";
import { describe, expect, it } from "vitest";
import { escapedName } from "./display-name.ts";
import {
  childDatasetPaths,
  compareEntries,
  datasetAt,
  datasetsBelow,
  isBrowsable,
  placeDatasets,
  toBrowseEntry,
  type Dataset,
} from "./listing.ts";
import { fileEntry } from "./test-kit.ts";

const none = new Set<string>();

const dataset = (name: string, mountpoint: string, mounted = true): Dataset & { mountpoint: string } => ({
  name,
  type: "filesystem",
  mounted,
  mountpoint,
  canMount: "on",
  encrypted: false,
  usedBytes: 0,
  availableBytes: 0,
  compression: "off",
  quotaBytes: null,
  sizeBytes: null,
  sparse: null,
  readOnly: false,
});

describe("escapedName", () => {
  it("keeps valid UTF-8 and escapes every invalid byte", () => {
    expect(escapedName(Buffer.from("zażółć 📁"))).toBe("zażółć 📁");
    expect(escapedName(Buffer.from([0x62, 0xff, 0x61]))).toBe("b\\xffa");
    // A truncated sequence, an overlong encoding, a surrogate and a lone continuation byte.
    expect(escapedName(Buffer.from([0xc5, 0x41]))).toBe("\\xc5A");
    expect(escapedName(Buffer.from([0xc0, 0xaf]))).toBe("\\xc0\\xaf");
    expect(escapedName(Buffer.from([0xed, 0xa0, 0x80]))).toBe("\\xed\\xa0\\x80");
    expect(escapedName(Buffer.from([0x80, 0xe2, 0x82, 0xac]))).toBe("\\x80€");
  });
});

describe("toBrowseEntry", () => {
  it("describes files, folders, datasets, links, special and unreadable entries", () => {
    const datasets = new Set(["photos", "photos/2024"]);
    const entries = [
      toBrowseEntry(fileEntry("a.txt", { size: 5 }), "", datasets),
      toBrowseEntry(fileEntry("photos", { kind: "directory", size: 0 }), "", datasets),
      toBrowseEntry(fileEntry("2024", { kind: "directory", size: 0 }), "photos", datasets),
      toBrowseEntry(fileEntry("2023", { kind: "directory", size: 0 }), "photos", datasets),
      toBrowseEntry(fileEntry("link", { kind: "symlink", size: 0, linkTarget: "../x" }), "", none),
      toBrowseEntry(fileEntry("pipe", { kind: "special", size: 0 }), "", none),
      toBrowseEntry(fileEntry("closed", { error: "Permission denied", size: 0, modifiedAt: null }), "", none),
      toBrowseEntry(fileEntry("odd", { error: "Cannot be read (ENOSPC)", size: 0 }), "", none),
      toBrowseEntry(fileEntry("b�a", { nameIsUtf8: false, nameBase64: Buffer.from([0x62, 0xff, 0x61]).toString("base64") }), "", none),
      toBrowseEntry(fileEntry("b�l", { kind: "symlink", nameIsUtf8: false, nameBase64: "Yv9s", linkTarget: "t" }), "", none),
    ];
    for (const entry of entries) expect(browseEntrySchema.safeParse(entry).success).toBe(true);
    expect(entries.map(({ name, type, downloadable, reason }) => [name, type, downloadable, reason])).toEqual([
      ["a.txt", "file", true, undefined],
      ["photos", "dataset", false, "not-a-file"],
      ["2024", "dataset", false, "not-a-file"],
      ["2023", "directory", false, "not-a-file"],
      ["link", "symlink", false, "symlink"],
      ["pipe", "special", false, "special"],
      ["closed", "file", false, "unreadable"],
      ["odd", "file", false, "unreadable"],
      ["b�a", "file", false, "not-utf8"],
      ["b�l", "symlink", false, "not-utf8"],
    ]);
    expect(entries[0]).toMatchObject({ sizeBytes: 5, displayName: "a.txt" });
    expect(entries[1]).toMatchObject({ sizeBytes: null });
    expect(entries[4]).toMatchObject({ linkTarget: "../x", sizeBytes: null });
    expect(entries[6]).toMatchObject({ error: { code: "EACCES" }, sizeBytes: null, modifiedAt: null });
    expect(entries[7]?.error).toEqual({ code: "ENOSPC" });
    expect(entries[8]).toMatchObject({ displayName: "b\\xffa", sizeBytes: 1 });
  });
});

describe("compareEntries", () => {
  it("puts folders first, compares numbers by value and ignores case, then the exact name", () => {
    const entries = ["file10", "File2", "file2", "zeta", "Alpha"].map((name) => toBrowseEntry(fileEntry(name), "", none));
    const folders = ["zdir", "adir"].map((name) => toBrowseEntry(fileEntry(name, { kind: "directory" }), "", new Set(["zdir"])));
    expect([...entries, ...folders].toSorted(compareEntries).map((entry) => entry.name)).toEqual([
      "adir",
      "zdir",
      "Alpha",
      "File2",
      "file2",
      "file10",
      "zeta",
    ]);
  });
});

describe("placing datasets", () => {
  const pool = [
    dataset("tank", "/tank"),
    dataset("tank/data", "/tank/data"),
    dataset("tank/data/deep", "/tank/data/deeper/deep"),
    dataset("tank/database", "/tank/database"),
    dataset("tank/away", "/elsewhere"),
    dataset("tank/off", "/tank/off", false),
    dataset("tank/legacy", "legacy"),
  ];

  it("places mounted datasets under the scope root's mountpoint, as the helper does", () => {
    const placed = placeDatasets(pool, dataset("tank", "/tank"));
    expect(placed).toEqual([
      { name: "tank", path: "" },
      { name: "tank/data", path: "data" },
      { name: "tank/data/deep", path: "data/deeper/deep" },
      { name: "tank/database", path: "database" },
    ]);
    expect([...childDatasetPaths(placed)]).toEqual(["data", "data/deeper/deep", "database"]);
    // A dataset scope places only its own datasets; one mounted elsewhere is its own root.
    expect(placeDatasets(pool, dataset("tank/data", "/tank/data"))).toEqual([
      { name: "tank/data", path: "" },
      { name: "tank/data/deep", path: "deeper/deep" },
    ]);
    expect(placeDatasets(pool, dataset("tank/away", "/elsewhere"))).toEqual([{ name: "tank/away", path: "" }]);
  });

  it("finds the dataset a path is in by whole path parts", () => {
    const placed = placeDatasets(pool, dataset("tank", "/tank"));
    expect(datasetAt(placed, "")).toBe("tank");
    expect(datasetAt(placed, "data")).toBe("tank/data");
    expect(datasetAt(placed, "data/deeper")).toBe("tank/data");
    expect(datasetAt(placed, "data/deeper/deep/x")).toBe("tank/data/deep");
    expect(datasetAt(placed, "databas")).toBe("tank");
    expect(datasetAt(placed, "database/x")).toBe("tank/database");
  });

  it("lists the datasets strictly below one that hold a snapshot, never a name that only starts the same", () => {
    const placed = placeDatasets(pool, dataset("tank", "/tank"));
    const holding = new Set(["tank/data/deep", "tank/database", "tank/away"]);
    expect(datasetsBelow(placed, "tank", holding)).toEqual([
      { dataset: "tank/data/deep", path: "data/deeper/deep" },
      { dataset: "tank/database", path: "database" },
    ]);
    expect(datasetsBelow(placed, "tank/data", holding)).toEqual([{ dataset: "tank/data/deep", path: "data/deeper/deep" }]);
    expect(datasetsBelow(placed, "tank/data/deep", holding)).toEqual([]);
  });

  it("browses only a mounted filesystem with an absolute mountpoint", () => {
    expect(isBrowsable(dataset("tank", "/tank"))).toBe(true);
    expect(isBrowsable(dataset("tank/off", "/tank/off", false))).toBe(false);
    expect(isBrowsable(dataset("tank/legacy", "legacy"))).toBe(false);
    expect(isBrowsable({ ...dataset("tank/never", "/tank/never"), canMount: "off" })).toBe(false);
    expect(
      isBrowsable({
        name: "tank/vol",
        type: "zvol",
        mounted: false,
        mountpoint: null,
        canMount: null,
        encrypted: false,
        usedBytes: 0,
        availableBytes: 0,
        compression: "off",
        quotaBytes: null,
        sizeBytes: null,
        sparse: null,
        readOnly: false,
      }),
    ).toBe(false);
  });
});
