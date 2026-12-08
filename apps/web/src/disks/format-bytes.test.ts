import { describe, expect, it } from "vitest";
import { formatSize } from "./format-bytes.ts";

describe("formatSize", () => {
  it("shows a size in decimal units, with one decimal under 100", () => {
    expect(formatSize(0)).toBe("0 B");
    expect(formatSize(1_500_000_000_000)).toBe("1.5 TB");
    expect(formatSize(400_000_000_000)).toBe("400 GB");
    expect(formatSize(null)).toBe("—");
  });

  it("takes the next unit when a size rounds up to 1000 of its own", () => {
    expect(formatSize(999_999_668_224)).toBe("1.0 TB");
    expect(formatSize(999_400_000_000)).toBe("999 GB");
  });
});
