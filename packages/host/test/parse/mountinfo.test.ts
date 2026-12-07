import { describe, expect, it } from "vitest";
import { decodeMountInfoEscapes, parseMountInfo } from "../../src/real/parse/mountinfo.ts";
import { readFixture } from "../support/fixture.ts";

describe("parseMountInfo", () => {
  it("reads mount point, type and source, and decodes octal escapes", () => {
    const entries = parseMountInfo(readFixture("mountinfo/mountinfo.txt"));
    expect(entries.map((entry) => entry.mountPoint)).toEqual(["/", "/mnt/share", "/mnt/my share\ttabbed", "/tank", "/mnt/back\\slash"]);
    expect(entries[1]).toEqual({ mountPoint: "/mnt/share", fileSystemType: "cifs", source: "//nas.local/Photos" });
    expect(entries[2]?.source).toBe("//nas.local/My Docs");
    expect(entries[3]?.fileSystemType).toBe("zfs");
  });

  it("does not take a mount point named `-` for the separator", () => {
    expect(parseMountInfo("50 22 0:42 / - rw shared:9 - cifs //nas/x rw\n")).toEqual([
      { mountPoint: "-", fileSystemType: "cifs", source: "//nas/x" },
    ]);
  });

  it("rejects a line it cannot read", () => {
    expect(() => parseMountInfo("garbage line\n")).toThrow(/mountinfo/);
  });
});

describe("decodeMountInfoEscapes", () => {
  it("decodes space, tab, newline and backslash", () => {
    expect(decodeMountInfoEscapes("a\\040b\\011c\\012d\\134e")).toBe("a b\tc\nd\\e");
  });
});
