import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditPageSchema, jobDetailSchema, runDetailSchema, runLogPageSchema } from "@notlost/contracts";
import { relocateMountpoints, startTestHelper, type TestHelper } from "@notlost/helper/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHelperClient } from "../../helper/index.ts";
import { startTestServer, type TestServer } from "../../test-support.ts";
import { seedDisk } from "../disks/test-kit.ts";

const SHARE = { address: "//nas/photos", username: "me", password: "secret" } as const;

let tmpDir: string;
let helper: TestHelper;
let server: TestServer;

beforeEach(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "nl-"));
  helper = await startTestHelper({ tmpDir });
  const poolRoot = join(tmpDir, "pools");
  mkdirSync(join(poolRoot, "tank"), { recursive: true });
  relocateMountpoints(helper.fakes, poolRoot);
  helper.fakes.smb.addShare({ unc: SHARE.address, username: SHARE.username, password: SHARE.password });
  const mount = helper.fakes.smb.mount.bind(helper.fakes.smb);
  helper.fakes.smb.mount = async (request) => {
    await mount(request);
    // The helper's empty-source guard looks at the mounted folder itself; the fake rsync copies the tree it is given.
    writeFileSync(join(request.mountPoint, "keep.jpg"), "kept");
    helper.fakes.rsync.setTree(request.mountPoint, { "keep.jpg": 4, "new.jpg": 7 });
  };
  helper.fakes.rsync.setTree(join(poolRoot, "tank", "backups/photos"), { "keep.jpg": 4, "old/a.jpg": 1, "old/b.jpg": 1 });

  helper.fakes.usb.addDevice({ busId: "2-1", vendor: "0781", product: "5583", serial: "S1", blockDevices: ["sdb"] });
  const poolGuid = helper.fakes.zfsHost.addPool({ name: "tank", devices: ["sdb"] });
  server = await startTestServer({
    databasePath: helper.host.databasePath,
    helper: createHelperClient({ socketPath: helper.socketPath, callTimeoutMs: 5000 }),
    // The fake ZFS dates snapshots by the real time; a server clock behind it would skip the after-run prune.
    clock: () => new Date(),
    diskTimings: { presenceIntervalMs: 25, wakePollMs: 10 },
  });
  seedDisk(server.app.database.db, { id: "d1", label: "Photos disk", serial: "S1", busId: "2-1", poolName: "tank", guid: poolGuid });
  await server.signIn();
  await server.app.services.sync.ready;
});

afterEach(async () => {
  await server.app.close();
  await helper.close();
  rmSync(tmpDir, { recursive: true, force: true });
});

describe("sync jobs and runs on a real helper", () => {
  it("creates a job, runs it through the pool's queue and audits the mirror's deletions", async () => {
    const created = await server.request({
      method: "POST",
      url: "/api/jobs",
      payload: {
        name: "Photos",
        ...SHARE,
        sourceSubpath: "",
        poolId: "pool-d1",
        destinationPath: "backups/photos",
        mirror: true,
        excludes: [],
        enabled: true,
      },
    });
    expect(created.statusCode).toBe(201);
    const job = jobDetailSchema.parse(created.json());
    expect(created.body).not.toContain(SHARE.password);

    const started = await server.request({ method: "POST", url: `/api/jobs/${job.id}/runs`, payload: { dryRun: false, keepAwake: false } });
    expect(started.statusCode).toBe(202);
    const { runId } = started.json<{ runId: string }>();

    const run = await vi.waitFor(
      async () => {
        const detail = runDetailSchema.parse((await server.request({ method: "GET", url: `/api/runs/${runId}` })).json());
        expect(detail.status).toBe("succeeded");
        return detail;
      },
      { timeout: 5000, interval: 25 },
    );
    expect(run).toMatchObject({
      jobName: "Photos",
      poolId: "pool-d1",
      poolName: "tank",
      diskLabel: "Photos disk",
      diskIds: ["d1"],
      filesCopied: 1,
      bytesCopied: 7,
      filesDeleted: 2,
      error: null,
      warning: null,
      snapshotName: expect.stringMatching(/^notlost-auto-\d{8}T\d{6}Z$/),
      snapshotDataset: "tank",
    });
    expect(run.steps.map((step) => step.step)).toEqual(["queued", "waking", "mounting", "copying", "snapshot", "pruning", "finishing"]);

    const log = runLogPageSchema.parse((await server.request({ method: "GET", url: `/api/runs/${runId}/log` })).json());
    expect(log.lines.filter((line) => line.kind === "copied").map((line) => line.text)).toEqual(["new.jpg"]);
    expect(log.lines.filter((line) => line.kind === "deleted").map((line) => line.text)).toEqual(["old/a.jpg", "old/b.jpg"]);

    const audit = auditPageSchema.parse((await server.request({ method: "GET", url: "/api/audit" })).json());
    const mirrorDeletes = audit.entries.filter((entry) => entry.action === "mirror-delete");
    expect(mirrorDeletes).toHaveLength(1);
    expect(mirrorDeletes[0]).toMatchObject({ pool: { id: "pool-d1", name: "tank" }, disk: { id: "d1", name: "Photos disk" } });
    expect(mirrorDeletes[0]?.detail).toBe(`Run ${runId} of job "Photos" deleted 2 files: old/a.jpg, old/b.jpg.`);
    expect(helper.fakes.smb.mountTable().size).toBe(0);
  });
});
