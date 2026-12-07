import { describe, expect, it } from "vitest";
import { chooseRange, contentDisposition, entityTag, ifRangeMatches, planDownload } from "./download.ts";

const file = { name: "a.bin", sizeBytes: 1000, modifiedAt: new Date("2026-02-01T10:00:00.000Z") };

describe("chooseRange", () => {
  it("serves one range, a suffix or an open end", () => {
    expect(chooseRange("bytes=0-99", 1000)).toEqual({ kind: "partial", range: { start: 0, length: 100 } });
    expect(chooseRange("bytes=990-", 1000)).toEqual({ kind: "partial", range: { start: 990, length: 10 } });
    expect(chooseRange("bytes=-10", 1000)).toEqual({ kind: "partial", range: { start: 990, length: 10 } });
    expect(chooseRange("bytes=-5000", 1000)).toEqual({ kind: "partial", range: { start: 0, length: 1000 } });
    expect(chooseRange("bytes=900-5000", 1000)).toEqual({ kind: "partial", range: { start: 900, length: 100 } });
  });

  it("sends the whole file for several ranges or a header it can't read", () => {
    for (const header of [undefined, "bytes=0-1,5-9", "bytes=", "bytes=-", "items=0-1", "bytes=5-1", "bytes=a-b"]) {
      expect(chooseRange(header, 1000)).toEqual({ kind: "whole" });
    }
  });

  it("refuses a range past the end", () => {
    expect(chooseRange("bytes=1000-", 1000)).toEqual({ kind: "unsatisfiable" });
    expect(chooseRange("bytes=-0", 1000)).toEqual({ kind: "unsatisfiable" });
    expect(chooseRange("bytes=0-", 0)).toEqual({ kind: "unsatisfiable" });
  });
});

describe("If-Range", () => {
  it("lets the range through only for the current tag or date", () => {
    expect(entityTag(file)).toBe(`W/"3e8-${new Date("2026-02-01T10:00:00.000Z").getTime().toString(16)}"`);
    expect(ifRangeMatches(entityTag(file), file)).toBe(true);
    expect(ifRangeMatches('W/"3e8-0"', file)).toBe(false);
    expect(ifRangeMatches('"strong"', file)).toBe(false);
    expect(ifRangeMatches("Sun, 01 Feb 2026 10:00:00 GMT", file)).toBe(true);
    expect(ifRangeMatches("Sun, 01 Feb 2026 10:00:01 GMT", file)).toBe(false);
    expect(ifRangeMatches("not a date", file)).toBe(false);
    expect(planDownload(file, "bytes=0-9", 'W/"other"')).toMatchObject({ status: 200, range: { start: 0, length: 1000 } });
  });
});

describe("contentDisposition", () => {
  it("gives an ASCII fallback and the exact name in filename*", () => {
    expect(contentDisposition("report.pdf")).toBe(`attachment; filename="report.pdf"; filename*=UTF-8''report.pdf`);
    expect(contentDisposition('a"b\\c;d\r\ne/f')).toBe(`attachment; filename="a_b_c_d__e_f"; filename*=UTF-8''a%22b%5Cc%3Bd%0D%0Ae%2Ff`);
    expect(contentDisposition("zdjęcie (1)'*.jpg")).toBe(
      `attachment; filename="zdj_cie (1)'*.jpg"; filename*=UTF-8''zdj%C4%99cie%20%281%29%27%2A.jpg`,
    );
  });
});

describe("planDownload", () => {
  it("answers 200, 206 or 416 with the headers of a download", () => {
    const whole = planDownload(file, undefined, undefined);
    expect(whole).toEqual({
      status: 200,
      range: { start: 0, length: 1000 },
      headers: {
        "content-type": "application/octet-stream",
        "content-disposition": `attachment; filename="a.bin"; filename*=UTF-8''a.bin`,
        "x-content-type-options": "nosniff",
        "content-security-policy": "sandbox; default-src 'none'",
        "cache-control": "no-store",
        "accept-ranges": "bytes",
        etag: entityTag(file),
        "last-modified": "Sun, 01 Feb 2026 10:00:00 GMT",
        "content-length": 1000,
      },
    });
    expect(planDownload(file, "bytes=10-19", entityTag(file))).toMatchObject({
      status: 206,
      range: { start: 10, length: 10 },
      headers: { "content-range": "bytes 10-19/1000", "content-length": 10 },
    });
    expect(planDownload(file, "bytes=2000-", undefined)).toMatchObject({ status: 416, headers: { "content-range": "bytes */1000" } });
  });
});
