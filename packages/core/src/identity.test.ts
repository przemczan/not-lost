import { describe, expect, it } from "vitest";
import { IN_MEMORY, disks, listKnownDisks, migrate, openDatabase, readSmbShare, smbShares } from "./index.ts";

const now = "2026-01-01T00:00:00.000Z";

describe("identity queries", () => {
  it("lists known disks with identity columns only", () => {
    const database = openDatabase(IN_MEMORY);
    migrate(database);
    database.db
      .insert(disks)
      .values({
        id: "d1",
        label: "Backup",
        usbVendor: "1",
        usbProduct: "2",
        usbSerial: "3",
        usbPort: "2-1",
        poolName: "tank",
        poolGuid: "42",
        createdAt: now,
        updatedAt: now,
      })
      .run();
    expect(listKnownDisks(database.db)).toEqual([
      { id: "d1", usbVendor: "1", usbProduct: "2", usbSerial: "3", poolName: "tank", poolGuid: "42" },
    ]);
    database.sqlite.close();
  });

  it("reads one share's credentials by id", () => {
    const database = openDatabase(IN_MEMORY);
    migrate(database);
    database.db
      .insert(smbShares)
      .values({ id: "s1", address: "//nas/data", username: "u", encryptedPassword: "v1.a.b", createdAt: now, updatedAt: now })
      .run();
    expect(readSmbShare(database.db, "s1")).toEqual({ id: "s1", address: "//nas/data", username: "u", encryptedPassword: "v1.a.b" });
    expect(readSmbShare(database.db, "none")).toBeUndefined();
    database.sqlite.close();
  });
});
