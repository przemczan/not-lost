import { browseEntrySchema } from "@notlost/contracts";
import { describe, expect, it } from "vitest";
import { escapedName } from "./display-name.ts";
import { childDatasetPaths, compareEntries, toBrowseEntry } from "./listing.ts";
import { fileEntry } from "./test-kit.ts";

const none = new Set<string>();

const dataset = (name: string, mountpoint: string | null, mounted = true) => ({
  name,
  mounted,
  mountpoint,
  canMount: "on" as const,
  encrypted: false,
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

describe("childDatasetPaths", () => {
  it("places mounted datasets under the root dataset's mountpoint, as the helper does", () => {
    const paths = childDatasetPaths(
      [
        dataset("tank", "/tank"),
        dataset("tank/data", "/tank/data"),
        dataset("tank/data/deep", "/tank/data/deeper/deep"),
        dataset("tank/away", "/elsewhere"),
        dataset("tank/off", "/tank/off", false),
        dataset("tank/legacy", "legacy"),
      ],
      "tank",
    );
    expect([...paths]).toEqual(["data", "data/deeper/deep"]);
    expect(childDatasetPaths([dataset("tank", null)], "tank")).toEqual(new Set());
  });
});
