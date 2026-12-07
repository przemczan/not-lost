import { describe, expect, it } from "vitest";
import { hostPackageName } from "./index.ts";

describe("host package", () => {
  it("is named @notlost/host", () => {
    expect(hostPackageName).toBe("@notlost/host");
  });
});
