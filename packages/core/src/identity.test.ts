import { describe, expect, it } from "vitest";
import { IN_MEMORY, addDisk, listKnownTargets, migrate, openDatabase, readSmbShare, smbShares } from "./index.ts";

const now = "2026-01-01T00:00:00.000Z";

describe("identity queries", () => {
  it("lists known Disks with identity columns only, and known Pools with the vdev GUIDs known yet", () => {
    const database = openDatabase(IN_MEMORY);
    migrate(database);
    const disk = { label: "Backup", usbVendor: "1", usbProduct: "2", usbPort: "2-1", usbModel: null, sizeBytes: null };
    addDisk(
      database.db,
      {
        disk: { id: "d1", usbSerial: "3", ...disk },
        pools: [
          {
            pool: { id: "p1", name: "tank", guid: "42", layout: "single" },
            members: [{ diskId: "d1", vdevGuid: "v1", partitionUuid: "part-1", partitionNumber: 1, wholeDisk: false }],
          },
        ],
      },
      now,
    );
    // A migrated Pool: its member's device isn't known until the first wake.
    addDisk(
      database.db,
      {
        disk: { id: "d2", usbSerial: "4", ...disk, label: "Other" },
        pools: [
          {
            pool: { id: "p2", name: "old", guid: "43", layout: "single" },
            members: [{ diskId: "d2", vdevGuid: null, partitionUuid: null, partitionNumber: null, wholeDisk: null }],
          },
        ],
      },
      now,
    );

    const known = listKnownTargets(database.db);
    expect(known.disks.toSorted((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: "d1", usbVendor: "1", usbProduct: "2", usbSerial: "3" },
      { id: "d2", usbVendor: "1", usbProduct: "2", usbSerial: "4" },
    ]);
    expect(known.pools.toSorted((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: "p1", name: "tank", guid: "42", memberVdevGuids: ["v1"] },
      { id: "p2", name: "old", guid: "43", memberVdevGuids: [] },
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
