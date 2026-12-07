import { describe, expect, it } from "vitest";
import { userIdOf } from "./peer-user.ts";

const unknownUser = (): string => {
  throw new Error("getent exited 2");
};

describe("userIdOf", () => {
  it("reads the uid from the user's entry", () => {
    expect(userIdOf("notlost", () => "notlost:x:997:997:NotLost:/:/usr/sbin/nologin\n")).toBe(997);
  });

  it("refuses an unknown user", () => {
    expect(() => userIdOf("notlost", unknownUser)).toThrow('There is no user "notlost" to serve.');
  });

  it("refuses an entry for another user or without a uid", () => {
    expect(() => userIdOf("notlost", () => "other:x:997:997::/:/bin/false")).toThrow(/has no uid/);
    expect(() => userIdOf("notlost", () => "notlost:x::997::/:/bin/false")).toThrow(/has no uid/);
    expect(() => userIdOf("notlost", () => "notlost:x:-1:997::/:/bin/false")).toThrow(/has no uid/);
  });
});
