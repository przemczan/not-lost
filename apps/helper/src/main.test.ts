import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("helper entry", () => {
  it("says it is not implemented yet", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    await import("./main.ts");

    expect(log).toHaveBeenCalledWith("notlost-helper: not implemented yet");
  });
});
