import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import {
  decryptSecret,
  listDisks,
  listPoolMembers,
  listPoolsOnDisk,
  listSyncJobs,
  openDatabase,
  type SyncJobWithShare,
} from "@notlost/core";
import { startTestHelper, type TestHelper } from "@notlost/helper/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHelperClient } from "../../helper/index.ts";
import { seedDisk } from "../disks/test-kit.ts";
import { runNasSyncImport } from "./index.ts";

const PASSWORDS = ["pw-photos-1", "pw-docs-2", "pw-overlap-3", "pw-clash-4", "pw-outside-5", "pw-mismatch-6", "pw-gone-7", "pw-known-8"];

let tmpDir: string | undefined;
let helper: TestHelper | undefined;

afterEach(async () => {
  await helper?.close();
  if (tmpDir !== undefined) rmSync(tmpDir, { recursive: true, force: true });
  helper = undefined;
  tmpDir = undefined;
});

async function start(options: { readonly withoutKey?: boolean } = {}): Promise<TestHelper> {
  tmpDir = mkdtempSync(join(tmpdir(), "nl-"));
  helper = await startTestHelper({ tmpDir, ...options });
  return helper;
}

async function runImport(test: TestHelper, input: string | Buffer): Promise<{ readonly code: number; readonly output: string }> {
  let output = "";
  const sink = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      output += chunk.toString();
      callback();
    },
  });
  const code = await runNasSyncImport({
    databasePath: test.host.databasePath,
    helper: createHelperClient({ socketPath: test.socketPath, callTimeoutMs: 5000 }),
    clock: () => new Date(),
    input: Readable.from([typeof input === "string" ? Buffer.from(input) : input]),
    output: sink,
  });
  return { code, output };
}

function stored(test: TestHelper): { readonly jobs: SyncJobWithShare[]; readonly diskLabels: string[] } {
  const database = openDatabase(test.host.databasePath, { readonly: true });
  try {
    return { jobs: listSyncJobs(database.db), diskLabels: listDisks(database.db).map((disk) => disk.label) };
  } finally {
    database.sqlite.close();
  }
}

/** Each Disk's Pools by name, with the Disks each Pool's members are on. */
function storedPools(
  test: TestHelper,
): Record<string, { readonly id: string; readonly name: string; readonly memberDisks: (string | null)[] }[]> {
  const database = openDatabase(test.host.databasePath, { readonly: true });
  try {
    return Object.fromEntries(
      listDisks(database.db).map((disk) => [
        disk.label,
        listPoolsOnDisk(database.db, disk.id).map((pool) => ({
          id: pool.id,
          name: pool.name,
          memberDisks: listPoolMembers(database.db, pool.id).map((member) => member.diskId),
        })),
      ]),
    );
  } finally {
    database.sqlite.close();
  }
}

const task = (id: string, device: string, source: string, destination: string, password: string, enabled = true) => ({
  id,
  device_id: device,
  source,
  destination,
  username: "me",
  password,
  enabled,
});

const config = {
  mount_path: "/mnt/sync_share",
  rsync_options: "artzh",
  devices: [
    // Its bus id changed since nas-sync saved it: found by its identity.
    { id: "9-9", label: "Backup A", pool: "tank", identity: "0781:5583:S1" },
    { id: "2-2", label: "Backup B", pool: "vault" },
    { id: "3-1", label: "Backup C", pool: "gone" },
    { id: "2-4", label: "Old name", pool: "known" },
  ],
  sync_tasks: [
    task("photos", "9-9", "//nas/photos/2024/", "/tank/backups/photos", PASSWORDS[0] ?? ""),
    task("docs", "9-9", "//nas/docs", "/tank/docs", PASSWORDS[1] ?? "", false),
    task("photos-sub", "9-9", "//nas/photos", "/tank/backups/photos/sub", PASSWORDS[2] ?? ""),
    task("Photos", "9-9", "//nas/other", "/tank/other", PASSWORDS[3] ?? ""),
    task("outside", "9-9", "//nas/x", "/elsewhere/x", PASSWORDS[4] ?? ""),
    task("b1", "2-2", "//nas/b", "/vault/b", PASSWORDS[5] ?? ""),
    task("c1", "3-1", "//nas/c", "/gone/c", PASSWORDS[6] ?? ""),
    task("d1", "2-4", "//nas/d", "/known/d1", PASSWORDS[7] ?? ""),
  ],
};

const cron = [
  "0 2 * * 1-5 /opt/nas-sync/sync-to-usb.sh --yes --device 9-9 --snapshot >> /logs/9-9.log 2>&1 # nas-sync-device:9-9",
  "0 3 * * * /opt/nas-sync/sync-to-usb.sh --yes --device 3-1 # nas-sync-device:3-1",
  "0 4 * * * /opt/nas-sync/sync-to-usb.sh --yes --device 2-4 # nas-sync-device:2-4",
  "0 5 * * 6 /opt/nas-sync/sync-to-usb.sh --yes --device 2-4 # nas-sync-device:2-4",
  "0 6 * * * /usr/local/bin/other-backup",
];

const frame = (json: unknown, lines: readonly string[] = cron): string =>
  [JSON.stringify(json, null, 2), "#notlost-crontab", ...lines, ""].join("\n");

/** Disk A asleep at a new port, disk B with another pool than config.json says, disk D already added; C isn't plugged in. */
function seedHost(test: TestHelper): void {
  const { usb, zfsHost } = test.fakes;
  usb.addDevice({ busId: "2-1", vendor: "0781", product: "5583", serial: "S1", blockDevices: ["sdb"] });
  zfsHost.addPool({ name: "tank", devices: ["sdb"] });
  usb.addDevice({ busId: "2-2", vendor: "0781", product: "5583", serial: "S2", blockDevices: ["sdc"] });
  zfsHost.addPool({ name: "other", devices: ["sdc"] });
  usb.addDevice({ busId: "2-4", vendor: "0781", product: "5583", serial: "S4", blockDevices: ["sdd"] });
  const knownGuid = zfsHost.addPool({ name: "known", devices: ["sdd"] });
  const database = openDatabase(test.host.databasePath);
  try {
    seedDisk(database.db, {
      id: "d-known",
      label: "Known",
      serial: "S4",
      busId: "2-4",
      poolName: "known",
      guid: knownGuid,
      poolId: "p-known",
    });
  } finally {
    database.sqlite.close();
  }
}

const expectNoPassword = (text: string): void => {
  for (const password of PASSWORDS) expect(text).not.toContain(password);
};

describe("importing nas-sync on a real helper", () => {
  it("adds the attached disks, creates their jobs with encrypted passwords and reports the rest", async () => {
    const test = await start();
    seedHost(test);
    const bind = vi.spyOn(test.fakes.usb, "bind");

    const { code, output } = await runImport(test, frame(config));

    expect(code).toBe(0);
    // Woken once by Add disk and put back to sleep.
    expect(bind.mock.calls.filter(([busId]) => busId === "2-1")).toHaveLength(1);
    expect(await test.fakes.usb.status("2-1")).toBe("unbound");
    expect(await test.fakes.usb.status("2-2")).toBe("unbound");

    const { jobs, diskLabels } = stored(test);
    expect(diskLabels.toSorted()).toEqual(["Backup A", "Known"]);
    // Each imported device is a Disk with its one Pool, and its jobs sync to that Pool.
    const pools = storedPools(test);
    const backupA = pools["Backup A"]?.[0];
    expect(pools["Backup A"]).toEqual([{ id: expect.any(String), name: "tank", memberDisks: [expect.any(String)] }]);
    expect(pools["Known"]).toEqual([{ id: "p-known", name: "known", memberDisks: ["d-known"] }]);
    const byName = new Map(jobs.map((job) => [job.job.name, job]));
    expect([...byName.keys()].toSorted()).toEqual(["d1", "docs", "photos"]);
    expect(byName.get("photos")).toMatchObject({
      share: { address: "//nas/photos", username: "me" },
      job: {
        sourceSubpath: "2024",
        destinationPath: "backups/photos",
        mirror: true,
        automaticSnapshots: true,
        excludes: [],
        enabled: true,
        schedule: { kind: "weekly", weekdays: [1, 2, 3, 4, 5], time: "02:00" },
      },
      poolName: "tank",
      diskLabel: "Backup A",
    });
    expect(byName.get("photos")?.job.poolId).toBe(backupA?.id);
    expect(byName.get("docs")?.job.poolId).toBe(backupA?.id);
    expect(byName.get("d1")?.job.poolId).toBe("p-known");
    expect(byName.get("docs")?.job).toMatchObject({ enabled: false, sourceSubpath: "", destinationPath: "docs" });
    expect(byName.get("d1")).toMatchObject({ diskLabel: "Known", job: { destinationPath: "d1", schedule: null } });
    for (const [name, password] of [
      ["photos", PASSWORDS[0]],
      ["docs", PASSWORDS[1]],
      ["d1", PASSWORDS[7]],
    ] as const) {
      const share = byName.get(name)?.share;
      expect(share).toBeDefined();
      if (share === undefined) continue;
      const binding = { id: share.id, address: share.address, username: share.username };
      expect(decryptSecret(test.host.key, share.encryptedPassword, binding)).toBe(password);
      expect(() => decryptSecret(test.host.key, share.encryptedPassword, { ...binding, username: "else" })).toThrow(
        "The secret does not match its key or its share.",
      );
    }

    expect(output).toContain("  Disk Backup A (9-9, pool tank): added");
    expect(output).toContain("    Job photos: imported, schedule Mon, Tue, Wed, Thu, Fri at 02:00");
    expect(output).toContain("    Job docs: imported, disabled, schedule Mon, Tue, Wed, Thu, Fri at 02:00");
    expect(output).toContain("  Disk Old name (2-4, pool known): already added as Known");
    expect(output).toContain("    Job d1: imported, schedule None");
    expect(output).toContain("  Job photos-sub on Backup A: destination: This folder overlaps the folder of job photos.");
    expect(output).toContain("  Job Photos on Backup A: id: This name is already used.");
    expect(output).toContain("  Job outside on Backup A: destination: it isn't a folder inside the pool's root, /tank.");
    expect(output).toContain(
      "  Disk Backup B (2-2, pool vault): The pools on this disk are other, not vault. Its sync tasks weren't imported: b1.",
    );
    expect(output).toContain("  Disk Backup C (3-1, pool gone): It isn't attached. Its sync tasks weren't imported: c1.");
    expect(output).toContain(`9-9 took a snapshot after each scheduled run (--snapshot): ${cron[0]}`);
    expect(output).toContain(`3-1's disk wasn't imported, so this line wasn't: ${cron[1]}`);
    expect(output).toContain(`2-4 has more than one crontab line, so its jobs got none: ${cron[2]}`);
    expect(output).toContain(`2-4 has more than one crontab line, so its jobs got none: ${cron[3]}`);
    expect(output).toContain(`A crontab line without a nas-sync-device tag was left as it is: ${cron[4]}`);
    expect(output).toContain("These rsync options weren't carried over, as NotLost's rsync options are fixed: -z -h");
    expect(output).toContain("Delete the plaintext passwords");
    expectNoPassword(output);

    const again = await runImport(test, frame(config));

    expect(again.code).toBe(0);
    expect(
      stored(test)
        .jobs.map((job) => job.job.id)
        .toSorted(),
    ).toEqual(jobs.map((job) => job.job.id).toSorted());
    expect(stored(test).diskLabels).toHaveLength(2);
    expect(again.output).toContain("  Disk Backup A (9-9, pool tank): already added as Backup A");
    expect(again.output).toContain("    Job photos: already imported, schedule Mon, Tue, Wed, Thu, Fri at 02:00");
    expect(again.output).toContain("    Job d1: already imported, schedule None");
    expectNoPassword(again.output);
  });

  it("gives every job of the disk a schedule its crontab line converts to, and reports a line that doesn't fit", async () => {
    const test = await start();
    seedHost(test);
    const single = { ...config, devices: [config.devices[0]], sync_tasks: config.sync_tasks.slice(0, 2) };

    const monthly = await runImport(test, frame(single, ["30 1 15 * * x # nas-sync-device:9-9"]));

    expect(monthly.code).toBe(0);
    expect(stored(test).jobs.map((job) => job.job.schedule)).toEqual([
      { kind: "monthly", day: 15, time: "01:30" },
      { kind: "monthly", day: 15, time: "01:30" },
    ]);
    expect(monthly.output).toContain("    Job photos: imported, schedule Monthly on day 15 at 01:30");
  });

  it("reports a crontab line that doesn't fit the picker and leaves the jobs without a schedule", async () => {
    const test = await start();
    seedHost(test);
    const single = { ...config, devices: [config.devices[0]], sync_tasks: config.sync_tasks.slice(0, 1) };
    const line = "0 2 31 * * x # nas-sync-device:9-9";

    const { code, output } = await runImport(test, frame(single, [line]));

    expect(code).toBe(0);
    expect(stored(test).jobs.map((job) => job.job.schedule)).toEqual([null]);
    expect(output).toContain(
      `Day 31 isn't in every month; the picker has days 1 to 28. Set a schedule on Backup A's jobs by hand: ${line}`,
    );
  });

  it("stops before writing anything when the key is missing", async () => {
    const test = await start({ withoutKey: true });
    seedHost(test);
    const bind = vi.spyOn(test.fakes.usb, "bind");

    const { code, output } = await runImport(test, frame(config));

    expect(code).toBe(1);
    expect(output).toContain("The key that protects saved passwords isn't on this machine");
    expect(output).toContain("Nothing was imported.");
    expect(bind).not.toHaveBeenCalled();
    expect(stored(test)).toEqual({ jobs: [], diskLabels: ["Known"] });
  });

  it("stops at a bad config.json, naming the field and never the password", async () => {
    const test = await start();
    seedHost(test);
    const bad = { ...config, sync_tasks: [...config.sync_tasks.slice(0, 2), { ...config.sync_tasks[2], username: 7 }] };

    const { code, output } = await runImport(test, frame(bad));

    expect(code).toBe(1);
    expect(output).toContain("sync_tasks.2.username: should be a string.");
    expectNoPassword(output);
    expect(stored(test).jobs).toEqual([]);
  });

  it("refuses input over 1 MiB", async () => {
    const test = await start();
    seedHost(test);

    const { code, output } = await runImport(test, Buffer.alloc(1024 * 1024 + 1, 0x20));

    expect(code).toBe(1);
    expect(output).toContain("The input is larger than 1 MiB.");
    expect(stored(test)).toEqual({ jobs: [], diskLabels: ["Known"] });
  });
});
