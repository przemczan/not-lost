import { AUDIT_PAGE_SIZE, auditPageSchema } from "@notlost/contracts";
import { auditEntries } from "@notlost/core";
import { afterEach, describe, expect, it } from "vitest";
import { fakeClock, startTestServer, type TestServer } from "../../test-support.ts";

let opened: TestServer | undefined;

afterEach(async () => {
  await opened?.app.close();
});

async function start(): Promise<{ server: TestServer; advance: (ms: number) => void }> {
  const clock = fakeClock();
  const server = await startTestServer({ clock: clock.clock });
  opened = server;
  await server.signIn();
  return { server, advance: (ms) => clock.advance(ms) };
}

describe("the audit log", () => {
  it("records who, when, what and the result, newest first", async () => {
    const { server: test, advance } = await start();
    test.app.services.audit.record({ action: "snapshot-remove", disk: { id: "d1", name: "Photos" }, result: "succeeded", detail: "one" });
    advance(1000);
    test.app.services.audit.record({ action: "pool-import-anyway", result: "failed", detail: "two" });

    const page = auditPageSchema.parse((await test.request({ method: "GET", url: "/api/audit" })).json());

    expect(page.entries.map((entry) => entry.detail)).toEqual(["two", "one"]);
    expect(page.entries[1]).toMatchObject({
      at: "2026-01-01T00:00:00.000Z",
      who: "admin",
      action: "snapshot-remove",
      disk: { id: "d1", name: "Photos" },
      result: "succeeded",
    });
    expect(page.entries[0]?.disk).toBeNull();
    expect(page).toMatchObject({ page: 1, pageCount: 1, disks: [{ id: "d1", name: "Photos" }] });
  });

  it("records the Pool an entry is about, and lists an older entry without one with pool null", async () => {
    const { server: test, advance } = await start();
    // As written before Pools: the row has no pool columns filled.
    test.app.database.sqlite
      .prepare(
        "INSERT INTO audit_entries (at, who, action, disk_id, disk_name, result, detail) VALUES ('2025-12-31T00:00:00.000Z', 'admin', 'snapshot-remove', 'd1', 'Photos', 'succeeded', 'older')",
      )
      .run();
    test.app.services.audit.record({
      action: "snapshot-prune",
      disk: { id: "d1", name: "Photos" },
      pool: { id: "p1", name: "tank" },
      result: "succeeded",
      detail: "newer",
    });
    advance(1000);
    test.app.services.audit.record({
      action: "pool-import-anyway",
      pool: { id: "p2", name: "vault" },
      result: "succeeded",
      detail: "pool only",
    });

    const page = auditPageSchema.parse((await test.request({ method: "GET", url: "/api/audit" })).json());

    expect(page.entries.map(({ detail, disk, pool }) => ({ detail, disk, pool }))).toEqual([
      { detail: "pool only", disk: null, pool: { id: "p2", name: "vault" } },
      { detail: "newer", disk: { id: "d1", name: "Photos" }, pool: { id: "p1", name: "tank" } },
      { detail: "older", disk: { id: "d1", name: "Photos" }, pool: null },
    ]);
  });

  it("is one empty page with nothing in it", async () => {
    const { server: test } = await start();

    expect((await test.request({ method: "GET", url: "/api/audit" })).json()).toEqual({ entries: [], page: 1, pageCount: 1, disks: [] });
  });

  it("pages at 50 entries, with the same-time entries newest first", async () => {
    const { server: test } = await start();
    for (let index = 0; index < AUDIT_PAGE_SIZE + 2; index += 1) {
      test.app.services.audit.record({ action: "snapshot-prune", result: "succeeded", detail: String(index) });
    }

    const first = auditPageSchema.parse((await test.request({ method: "GET", url: "/api/audit" })).json());
    const second = auditPageSchema.parse((await test.request({ method: "GET", url: "/api/audit?page=2" })).json());

    expect(first.entries).toHaveLength(AUDIT_PAGE_SIZE);
    expect(first.pageCount).toBe(2);
    expect(first.entries[0]?.detail).toBe("51");
    expect(second.entries.map((entry) => entry.detail)).toEqual(["1", "0"]);
  });

  it("filters by disk and lists each disk once under its latest name, sorted", async () => {
    const { server: test, advance } = await start();
    const { audit } = test.app.services;
    audit.record({ action: "snapshot-remove", disk: { id: "b", name: "Old name" }, result: "succeeded", detail: "x" });
    advance(1000);
    audit.record({ action: "snapshot-remove", disk: { id: "a", name: "Zebra" }, result: "succeeded", detail: "y" });
    advance(1000);
    audit.record({ action: "mirror-delete", disk: { id: "b", name: "New name" }, result: "failed", detail: "z" });

    const page = auditPageSchema.parse((await test.request({ method: "GET", url: "/api/audit?diskId=b" })).json());

    expect(page.entries.map((entry) => entry.detail)).toEqual(["z", "x"]);
    expect(page.disks).toEqual([
      { id: "b", name: "New name" },
      { id: "a", name: "Zebra" },
    ]);
  });

  it("refuses to change or delete an entry, even with raw SQL", async () => {
    const { server: test } = await start();
    test.app.services.audit.record({ action: "snapshot-remove", result: "succeeded", detail: "x" });
    const { sqlite } = test.app.database;

    expect(() => sqlite.prepare("UPDATE audit_entries SET detail = 'y'").run()).toThrow(/append-only/);
    expect(() => sqlite.prepare("DELETE FROM audit_entries").run()).toThrow(/append-only/);
    expect(test.app.database.db.select().from(auditEntries).all()).toHaveLength(1);
  });
});
