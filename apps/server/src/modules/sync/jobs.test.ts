import type { AuditRecord } from "../audit/audit-log.ts";
import type { CreateJobBody, Schedule, UpdateJobBody } from "@notlost/contracts";
import { eq, getSyncJob, IN_MEMORY, insertSyncRun, migrate, openDatabase, smbShares, syncRuns, type Database } from "@notlost/core";
import { beforeEach, describe, expect, it } from "vitest";
import { FakeUsbPort, FakeZfsHost } from "@notlost/host/fakes";
import { HelperError, HelperUnavailable } from "../../helper/index.ts";
import { createFakeHelperClient } from "../disks/testing.ts";
import { createJobService, type JobServiceDeps } from "./jobs.ts";
import { createScheduleService } from "./schedules/index.ts";
import { seedDisk, seedMirrorPool } from "./test-seed.ts";
import { SyncError, type EncryptPassword, type JobService } from "./types.ts";

const NOW = "2026-01-01T00:00:00.000Z";

let database: Database;
let audit: AuditRecord[];
let encrypted: Parameters<EncryptPassword>[0][];
let busy: Set<string>;
let ids: number;

const encrypt: EncryptPassword = (input) => {
  encrypted.push(input);
  return Promise.resolve(`cipher(${input.plaintext})`);
};

function service(overrides: Partial<JobServiceDeps> = {}): JobService {
  return createJobService({
    database,
    clock: () => new Date(NOW),
    audit: { record: (entry) => void audit.push(entry) },
    encryptPassword: encrypt,
    isBusy: (jobId) => busy.has(jobId),
    newId: () => `id-${String(++ids)}`,
    ...overrides,
  });
}

function body(overrides: Partial<CreateJobBody> = {}): CreateJobBody {
  return {
    name: "Photos",
    address: "//nas/photos",
    username: "me",
    password: "secret",
    sourceSubpath: "",
    poolId: "pool-d1",
    destinationPath: "photos",
    mirror: true,
    excludes: [],
    enabled: true,
    ...overrides,
  };
}

async function refusal(promise: Promise<unknown>): Promise<SyncError> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  if (!(error instanceof SyncError)) throw new Error("Expected a SyncError.", { cause: error });
  return error;
}

function storedBlob(shareId: string): string | undefined {
  return database.db.select().from(smbShares).where(eq(smbShares.id, shareId)).get()?.encryptedPassword;
}

beforeEach(() => {
  database = openDatabase(IN_MEMORY);
  migrate(database);
  seedDisk(database.db, { id: "d1", label: "Disk one" });
  seedDisk(database.db, { id: "d2", label: "Disk two" });
  audit = [];
  encrypted = [];
  busy = new Set();
  ids = 0;
});

async function created(jobs: JobService, overrides: Partial<CreateJobBody> = {}): Promise<string> {
  return (await jobs.create(body(overrides))).id;
}

describe("create", () => {
  it("saves the job with the encrypted password and never shows the password", async () => {
    const detail = await service().create(body({ excludes: ["*.tmp"] }));

    expect(detail).toMatchObject({
      id: "id-2",
      name: "Photos",
      poolId: "pool-d1",
      poolName: "d1",
      diskLabel: "Disk one",
      diskIds: ["d1"],
      excludes: ["*.tmp"],
      passwordSet: true,
      activeRun: null,
      lastRun: null,
      createdAt: NOW,
    });
    expect(encrypted).toEqual([{ shareId: "id-1", address: "//nas/photos", username: "me", plaintext: "secret" }]);
    expect(storedBlob("id-1")).toBe("cipher(secret)");
    expect(JSON.stringify(detail)).not.toContain("secret");
  });

  it("is listed and read back", async () => {
    const jobs = service();
    const detail = await jobs.create(body());
    expect(jobs.get(detail.id)).toEqual(detail);
    expect(jobs.list().map((job) => job.id)).toEqual([detail.id]);
    expect(jobs.list({ diskId: "d2" })).toEqual([]);
    expect(jobs.list({ poolId: "pool-d2" })).toEqual([]);
    expect(jobs.list({ poolId: "pool-d1" }).map((job) => job.id)).toEqual([detail.id]);
    expect(jobs.get("nope")).toBeNull();
  });

  it("lists the jobs of every Pool on a Disk with diskId, and of one Pool with poolId (sync 0008)", async () => {
    seedDisk(database.db, {
      id: "d3",
      label: "Disk three",
      pools: [
        { id: "p3a", name: "alpha" },
        { id: "p3b", name: "beta" },
      ],
    });
    seedMirrorPool(database.db, { id: "pm", name: "mirror" }, ["d2", "d3"]);
    const jobs = service();
    await jobs.create(body({ name: "A", poolId: "p3a" }));
    await jobs.create(body({ name: "B", poolId: "p3b" }));
    await jobs.create(body({ name: "M", poolId: "pm" }));
    await jobs.create(body({ name: "One", poolId: "pool-d1" }));
    const names = (filter: Parameters<JobService["list"]>[0]): string[] => jobs.list(filter).map((job) => job.name);
    expect(names({ diskId: "d3" })).toEqual(["A", "B", "M"]);
    expect(names({ diskId: "d2" })).toEqual(["M"]);
    expect(names({ poolId: "p3b" })).toEqual(["B"]);
    expect(names({ poolId: "pm", diskId: "d3" })).toEqual(["M"]);
    expect(names({ poolId: "p3a", diskId: "d2" })).toEqual([]);
    expect(jobs.list({ poolId: "pm" })[0]).toMatchObject({
      poolName: "mirror",
      diskLabel: "Disk three, Disk two",
      diskIds: ["d2", "d3"],
    });
  });

  it.each<[string, Partial<CreateJobBody>, string]>([
    ["% in the user name", { username: "me%" }, "username"],
    ["a control character in the user name", { username: "me\u0007" }, "username"],
    ["an address without //", { address: "nas/photos" }, "address"],
    ["an address with a further part", { address: "//nas/photos/more" }, "address"],
    ["a source with ..", { sourceSubpath: "a/../b" }, "sourceSubpath"],
    ["a destination with ..", { destinationPath: "../x" }, "destinationPath"],
    ["an absolute destination", { destinationPath: "/photos" }, "destinationPath"],
    ["an empty part in the destination", { destinationPath: "a//b" }, "destinationPath"],
    ["no destination", { destinationPath: "" }, "destinationPath"],
    ["101 excludes", { excludes: Array.from({ length: 101 }, (_, index) => `p${String(index)}`) }, "excludes"],
    ["an exclude with a newline", { excludes: ["a\nb"] }, "excludes"],
    ["a password over 1 KiB", { password: "x".repeat(1025) }, "password"],
    ["no password", { password: "" }, "password"],
    ["an empty name", { name: "   " }, "name"],
    ["an unknown pool", { poolId: "nope" }, "poolId"],
  ])("refuses %s", async (_label, overrides, field) => {
    const error = await refusal(service().create(body(overrides)));
    expect(error.code).toBe("invalid-request");
    expect(Object.keys(error.fields ?? {})).toContain(field);
    expect(encrypted).toEqual([]);
  });

  it("refuses a name in use without regard to case, before encrypting", async () => {
    const jobs = service();
    await jobs.create(body());
    encrypted.length = 0;
    const error = await refusal(jobs.create(body({ name: "PHOTOS", destinationPath: "other" })));
    expect(error.code).toBe("name-in-use");
    expect(error.fields).toHaveProperty("name");
    expect(encrypted).toEqual([]);
  });

  it.each([["photos"], ["photos/2024"]])("refuses the destination %s inside or equal to another job's", async (destinationPath) => {
    const jobs = service();
    await jobs.create(body({ destinationPath: "photos" }));
    encrypted.length = 0;
    const error = await refusal(jobs.create(body({ name: "Other", destinationPath })));
    expect(error.code).toBe("destination-overlaps");
    expect(error.fields).toHaveProperty("destinationPath");
    expect(error.message).toContain("Photos");
    expect(encrypted).toEqual([]);
  });

  it("refuses a destination that contains another job's", async () => {
    const jobs = service();
    await jobs.create(body({ destinationPath: "a/b/c" }));
    expect((await refusal(jobs.create(body({ name: "Parent", destinationPath: "a/b" })))).code).toBe("destination-overlaps");
    expect((await refusal(jobs.create(body({ name: "Same", destinationPath: "a/b/c" })))).code).toBe("destination-overlaps");
  });

  it("accepts siblings, a name prefix and the same folder on another pool", async () => {
    const jobs = service();
    await jobs.create(body({ destinationPath: "a/b" }));
    await jobs.create(body({ name: "Sibling", destinationPath: "a/c" }));
    await jobs.create(body({ name: "Prefix", destinationPath: "a/bc" }));
    await jobs.create(body({ name: "Other disk", poolId: "pool-d2", destinationPath: "a/b" }));
    expect(jobs.list()).toHaveLength(4);
  });

  it("checks overlaps per Pool, so the same folder on another Pool of the same Disk is fine (sync 0008)", async () => {
    seedDisk(database.db, {
      id: "d3",
      pools: [
        { id: "p3a", name: "alpha" },
        { id: "p3b", name: "beta" },
      ],
    });
    const jobs = service();
    await jobs.create(body({ name: "Alpha", poolId: "p3a", destinationPath: "photos" }));
    expect((await jobs.create(body({ name: "Beta", poolId: "p3b", destinationPath: "photos" }))).poolId).toBe("p3b");
    const error = await refusal(jobs.create(body({ name: "Alpha again", poolId: "p3a", destinationPath: "photos/2024" })));
    expect(error.code).toBe("destination-overlaps");
    expect(error.message).toContain("Alpha");
  });

  it("checks the name and the folder again after the helper answered, so two creates at once can't both win", async () => {
    const jobs = service();
    const [, sameName] = await Promise.all([jobs.create(body()), refusal(jobs.create(body({ name: "PHOTOS", destinationPath: "other" })))]);
    expect(sameName.code).toBe("name-in-use");

    const [, overlapping] = await Promise.all([
      jobs.create(body({ name: "A", destinationPath: "x" })),
      refusal(jobs.create(body({ name: "B", destinationPath: "x/y" }))),
    ]);
    expect(overlapping.code).toBe("destination-overlaps");
    expect(jobs.list().map((job) => job.name)).toEqual(["A", "Photos"]);
  });

  it("goes through the helper's secrets.encrypt by default", async () => {
    const helper = createFakeHelperClient({ usb: new FakeUsbPort(), zfsHost: new FakeZfsHost() });
    const jobs = createJobService({
      database,
      clock: () => new Date(NOW),
      audit: { record: () => undefined },
      helper,
      newId: () => `h-${String(++ids)}`,
    });
    await jobs.create(body());
    expect(helper.calls).toEqual([
      `secrets.encrypt ${JSON.stringify({ shareId: "h-1", address: "//nas/photos", username: "me", plaintext: "secret" })}`,
    ]);
    expect(storedBlob("h-1")).toBe("sealed:h-1");
  });

  it("needs a helper or an encrypt function", () => {
    expect(() => createJobService({ database, clock: () => new Date(NOW), audit: { record: () => undefined } })).toThrow(
      /helper or an encryptPassword/,
    );
  });

  it("maps helper errors", async () => {
    const unavailable = service({ encryptPassword: () => Promise.reject(new HelperUnavailable("down")) });
    expect((await refusal(unavailable.create(body()))).code).toBe("helper-unavailable");

    const noKey = service({ encryptPassword: () => Promise.reject(new HelperError("SecretKeyUnavailable", "no key")) });
    expect((await refusal(noKey.create(body()))).code).toBe("secret-key-unavailable");

    const other = service({ encryptPassword: () => Promise.reject(new HelperError("Internal", "boom")) });
    await expect(other.create(body())).rejects.toBeInstanceOf(HelperError);
    expect(service().list()).toEqual([]);
  });
});

describe("update", () => {
  it("refuses an unknown job and invalid input", async () => {
    const jobs = service();
    expect((await refusal(jobs.update("nope", { mirror: false }))).code).toBe("not-found");
    const id = await created(jobs);
    expect((await refusal(jobs.update(id, { username: "a%b" }))).code).toBe("invalid-request");
  });

  it.each<[string, UpdateJobBody]>([
    ["the address", { address: "//other/photos" }],
    ["the user name", { username: "you" }],
    ["the address with an empty password", { address: "//other/photos", password: "" }],
  ])("needs the password when %s changes", async (_label, patch) => {
    const jobs = service();
    const id = await created(jobs);
    const error = await refusal(jobs.update(id, patch));
    expect(error.code).toBe("password-required");
    expect(error.fields).toHaveProperty("password");
    expect(jobs.get(id)?.address).toBe("//nas/photos");
  });

  it("re-encrypts with the share id and the new address when a password comes with it", async () => {
    const jobs = service();
    const id = await created(jobs);
    encrypted.length = 0;
    const detail = await jobs.update(id, { address: "//other/photos", username: "you", password: "new" });
    expect(detail).toMatchObject({ address: "//other/photos", username: "you", passwordSet: true });
    expect(encrypted).toEqual([{ shareId: "id-1", address: "//other/photos", username: "you", plaintext: "new" }]);
    expect(storedBlob("id-1")).toBe("cipher(new)");
  });

  it("keeps the blob for an empty or missing password and for an unchanged address", async () => {
    const jobs = service();
    const id = await created(jobs);
    encrypted.length = 0;
    await jobs.update(id, { name: "Pictures", password: "" });
    await jobs.update(id, { address: "//nas/photos", username: "me" });
    expect(encrypted).toEqual([]);
    expect(storedBlob("id-1")).toBe("cipher(secret)");
    expect(jobs.get(id)?.name).toBe("Pictures");
  });

  it("writes the address and user name a new blob is bound to, even when another edit changed them meanwhile", async () => {
    const jobs = service();
    const id = await created(jobs);
    // The address change writes first; the password-only edit read the old address and writes last.
    await Promise.all([jobs.update(id, { address: "//other/photos", password: "new" }), jobs.update(id, { password: "again" })]);
    const share = database.db.select().from(smbShares).where(eq(smbShares.id, "id-1")).get();
    const last = encrypted.at(-1);
    expect(share).toMatchObject({
      address: last?.address,
      username: last?.username,
      encryptedPassword: `cipher(${last?.plaintext ?? ""})`,
    });
  });

  it("re-encrypts a new password for the same address", async () => {
    const jobs = service();
    const id = await created(jobs);
    await jobs.update(id, { password: "again" });
    expect(storedBlob("id-1")).toBe("cipher(again)");
  });

  it("has automatic snapshots on unless it is told otherwise, and turns them off and on", async () => {
    const jobs = service();
    const id = await created(jobs);
    expect(jobs.get(id)?.automaticSnapshots).toBe(true);
    await expect(jobs.update(id, { automaticSnapshots: false })).resolves.toMatchObject({ automaticSnapshots: false });
    await expect(jobs.update(id, { name: "Pictures" })).resolves.toMatchObject({ automaticSnapshots: false });
    await expect(jobs.update(id, { automaticSnapshots: true })).resolves.toMatchObject({ automaticSnapshots: true });

    const off = await created(jobs, { name: "Videos", destinationPath: "videos", automaticSnapshots: false });
    expect(jobs.get(off)?.automaticSnapshots).toBe(false);
  });

  it("enables and disables", async () => {
    const jobs = service();
    const id = await created(jobs);
    expect((await jobs.update(id, { enabled: false })).enabled).toBe(false);
    expect((await jobs.update(id, { enabled: true })).enabled).toBe(true);
  });

  it("excludes the job itself from the name and overlap checks", async () => {
    const jobs = service();
    const id = await created(jobs, { destinationPath: "a/b" });
    expect(await jobs.update(id, { name: "PHOTOS", destinationPath: "a/b/c" })).toMatchObject({ name: "PHOTOS", destinationPath: "a/b/c" });
    expect((await jobs.update(id, { destinationPath: "a" })).destinationPath).toBe("a");
  });

  it("refuses another job's name and overlaps after the disk or destination changes", async () => {
    const jobs = service();
    const first = await created(jobs, { destinationPath: "a" });
    const second = await created(jobs, { name: "Second", poolId: "pool-d2", destinationPath: "a" });
    expect((await refusal(jobs.update(second, { name: "photos" }))).code).toBe("name-in-use");
    expect((await refusal(jobs.update(second, { poolId: "pool-d1" }))).code).toBe("destination-overlaps");
    expect((await refusal(jobs.update(first, { poolId: "nope" }))).fields).toHaveProperty("poolId");
    expect(jobs.get(second)?.poolId).toBe("pool-d2");
  });

  it("checks the overlap again on the pool the job is on after the helper answered", async () => {
    const jobs = service();
    const moved = await created(jobs, { destinationPath: "x" });
    await created(jobs, { name: "Second", poolId: "pool-d2", destinationPath: "photos" });
    // The folder change waits for the helper; the pool change writes meanwhile.
    const [folder, pool] = await Promise.allSettled([
      jobs.update(moved, { destinationPath: "photos", password: "new" }),
      jobs.update(moved, { poolId: "pool-d2" }),
    ]);
    expect(pool.status).toBe("fulfilled");
    expect(folder.status === "rejected" && folder.reason instanceof SyncError && folder.reason.code).toBe("destination-overlaps");
    expect(jobs.get(moved)).toMatchObject({ poolId: "pool-d2", diskIds: ["d2"], destinationPath: "x" });
  });

  it("maps a helper failure and changes nothing", async () => {
    const jobs = service({ encryptPassword: () => Promise.reject(new HelperUnavailable("down")) });
    const id = (await service().create(body())).id;
    expect((await refusal(jobs.update(id, { password: "x", name: "Renamed" }))).code).toBe("helper-unavailable");
    expect(jobs.get(id)?.name).toBe("Photos");
  });
});

describe("delete", () => {
  it("refuses an unknown or busy job", async () => {
    const jobs = service();
    expect((await refusal(jobs.delete("nope"))).code).toBe("not-found");
    const { id } = await jobs.create(body());
    busy.add(id);
    expect((await refusal(jobs.delete(id))).code).toBe("job-busy");
    expect(jobs.get(id)).not.toBeNull();
    expect(audit).toEqual([]);
  });

  it("sees a queued run through the database by default", async () => {
    const jobs = createJobService({
      database,
      clock: () => new Date(NOW),
      audit: { record: () => undefined },
      encryptPassword: encrypt,
      newId: () => `id-${String(++ids)}`,
    });
    const { id } = await jobs.create(body());
    insertSyncRun(database.db, {
      id: "r1",
      jobId: id,
      jobName: "Photos",
      poolId: "pool-d1",
      poolName: "d1",
      diskLabel: "Disk one",
      trigger: "manual",
      status: "queued",
      step: "queued",
      queuedAt: NOW,
    });
    expect(jobs.get(id)?.activeRun?.id).toBe("r1");
    expect((await refusal(jobs.delete(id))).code).toBe("job-busy");
  });

  it("removes the job and share, audits it, and keeps the runs with a null job id", async () => {
    const jobs = service();
    const { id } = await jobs.create(body());
    insertSyncRun(database.db, {
      id: "r1",
      jobId: id,
      jobName: "Photos",
      poolId: "pool-d1",
      poolName: "d1",
      diskLabel: "Disk one",
      trigger: "manual",
      status: "succeeded",
      step: null,
      queuedAt: NOW,
      endedAt: NOW,
    });
    await jobs.delete(id);

    expect(jobs.get(id)).toBeNull();
    expect(storedBlob("id-1")).toBeUndefined();
    const run = database.db.select().from(syncRuns).where(eq(syncRuns.id, "r1")).get();
    expect(run).toMatchObject({ jobId: null, jobName: "Photos" });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      action: "sync-job-delete",
      pool: { id: "pool-d1", name: "d1" },
      disk: { id: "d1", name: "Disk one" },
      result: "succeeded",
    });
    expect(audit[0]?.detail).toBe('Deleted job "Photos" (//nas/photos to photos).');
    expect(audit[0]?.detail).not.toContain("secret");
  });
});

function scheduleSetAt(jobId: string): string | null | undefined {
  return getSyncJob(database.db, jobId)?.job.scheduleSetAt;
}

describe("schedules", () => {
  let now: Date;
  const clock = (): Date => now;
  const setAt = (minutes: number): string => {
    now = new Date(Date.parse("2026-03-10T12:00:00.000Z") + minutes * 60_000);
    return now.toISOString();
  };

  function scheduledService(): JobService {
    return service({ clock, schedules: createScheduleService({ database, clock, timeZone: "UTC" }) });
  }

  beforeEach(() => {
    now = new Date("2026-03-10T12:00:00.000Z");
  });

  it("stores a new job's schedule with its weekdays sorted, sets the baseline and fills the next run", async () => {
    const jobs = scheduledService();
    const detail = await jobs.create(body({ schedule: { kind: "weekly", weekdays: [5, 2], time: "02:00" } }));

    expect(detail).toMatchObject({ schedule: { kind: "weekly", weekdays: [2, 5], time: "02:00" }, nextRunAt: "2026-03-13T02:00:00.000Z" });
    expect(getSyncJob(database.db, detail.id)?.job.schedule).toEqual({ kind: "weekly", weekdays: [2, 5], time: "02:00" });
    expect(scheduleSetAt(detail.id)).toBe("2026-03-10T12:00:00.000Z");
    expect(jobs.list()[0]).toMatchObject({ nextRunAt: "2026-03-13T02:00:00.000Z" });

    const none = await jobs.create(body({ name: "Music", destinationPath: "music" }));
    expect(none).toMatchObject({ schedule: null, nextRunAt: null });
  });

  it("has no next run while disabled", async () => {
    const jobs = scheduledService();
    const { id } = await jobs.create(body({ enabled: false, schedule: { kind: "daily", time: "02:00" } }));
    expect(jobs.get(id)).toMatchObject({ schedule: { kind: "daily", time: "02:00" }, nextRunAt: null });
  });

  it("moves the baseline when the schedule changes or the job is enabled, and only then", async () => {
    const jobs = scheduledService();
    const { id } = await jobs.create(body({ schedule: { kind: "weekly", weekdays: [1, 3], time: "02:00" } }));
    setAt(1);
    await jobs.update(id, { name: "Pictures", schedule: { kind: "weekly", weekdays: [3, 1], time: "02:00" } });
    expect(scheduleSetAt(id)).toBe("2026-03-10T12:00:00.000Z");

    const changed = setAt(2);
    expect(await jobs.update(id, { schedule: { kind: "daily", time: "13:00" } })).toMatchObject({
      schedule: { kind: "daily", time: "13:00" },
      nextRunAt: "2026-03-10T13:00:00.000Z",
    });
    expect(scheduleSetAt(id)).toBe(changed);

    setAt(3);
    await jobs.update(id, { enabled: false });
    expect(scheduleSetAt(id)).toBe(changed);
    const enabled = setAt(4);
    await jobs.update(id, { enabled: true });
    expect(scheduleSetAt(id)).toBe(enabled);
    setAt(5);
    await jobs.update(id, { enabled: true });
    expect(scheduleSetAt(id)).toBe(enabled);

    const cleared = setAt(6);
    expect(await jobs.update(id, { schedule: null })).toMatchObject({ schedule: null, nextRunAt: null });
    expect(scheduleSetAt(id)).toBe(cleared);
  });

  it.each<[string, Schedule, string]>([
    ["a time out of range", { kind: "daily", time: "24:00" }, "schedule.time"],
    ["no weekdays", { kind: "weekly", weekdays: [], time: "02:00" }, "schedule.weekdays"],
    ["a weekday out of range", { kind: "weekly", weekdays: [8], time: "02:00" }, "schedule.weekdays"],
    ["a repeated weekday", { kind: "weekly", weekdays: [1, 1], time: "02:00" }, "schedule.weekdays"],
    ["a day out of range", { kind: "monthly", day: 29, time: "02:00" }, "schedule.day"],
  ])("refuses %s with the schedule's field", async (_label, schedule, field) => {
    const jobs = scheduledService();
    const onCreate = await refusal(jobs.create(body({ schedule })));
    expect(onCreate.code).toBe("invalid-request");
    expect(onCreate.fields).toHaveProperty([field]);
    const id = await created(jobs, { name: "Other", destinationPath: "other" });
    const updated = await refusal(jobs.update(id, { schedule }));
    expect(updated.fields).toHaveProperty([field]);
  });

  it("tells its listeners after each create, edit and delete, until they unsubscribe", async () => {
    const jobs = scheduledService();
    let calls = 0;
    const off = jobs.onChange(() => {
      calls += 1;
    });
    const { id } = await jobs.create(body());
    await jobs.update(id, { name: "Pictures" });
    await refusal(jobs.update(id, { username: "a%b" }));
    await jobs.delete(id);
    expect(calls).toBe(3);

    off();
    await jobs.create(body());
    expect(calls).toBe(3);
  });
});
