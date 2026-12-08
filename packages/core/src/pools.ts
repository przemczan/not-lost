import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Db, Executor } from "./database.ts";
import { insertDisk, type DiskRow, type NewDisk, type StoredProblem } from "./disks.ts";
import { datasetRetention, disks, poolMembers, pools, type PoolLayoutValue } from "./schema.ts";

export type PoolRow = typeof pools.$inferSelect;
export type PoolMemberRow = typeof poolMembers.$inferSelect;

/** A Pool as Add disk saves it. The space and problem columns start empty; the policy starts at 7, 4, 6 and 0. */
export interface NewPool {
  readonly id: string;
  readonly name: string;
  readonly guid: string;
  readonly layout: PoolLayoutValue;
}

/**
 * What locates a member's device (devices 0006). Null while unknown: a migrated Pool's member until its first wake.
 * `partitionUuid` and `partitionNumber` stay null for a Whole disk.
 */
export interface MemberDevice {
  readonly vdevGuid: string | null;
  readonly partitionUuid: string | null;
  /** The Partition's number on its Disk, read-only: what the screens show as "Partition 2". */
  readonly partitionNumber: number | null;
  readonly wholeDisk: boolean | null;
}

export interface NewPoolMember extends MemberDevice {
  /** Null while the member's Disk isn't added. */
  readonly diskId: string | null;
}

export interface StoredSpace {
  readonly sizeBytes: number;
  readonly allocatedBytes: number;
  /** ISO UTC. */
  readonly at: string;
}

/** A retention policy, shaped as the contracts' `RetentionPolicy`: core doesn't depend on @notlost/contracts. */
export interface StoredRetention {
  readonly days: number;
  readonly weeks: number;
  readonly months: number;
  readonly years: number;
}

/** A dataset's own policy, by its path below the pool (snapshots 0005). */
export interface StoredDatasetRetention {
  readonly datasetPath: string;
  readonly policy: StoredRetention;
}

/** A stored Mirror's member on no Disk that the Disk being added holds (devices 0006). */
export interface PoolMemberLink {
  readonly poolId: string;
  readonly vdevGuid: string;
  readonly device: Omit<MemberDevice, "vdevGuid">;
}

/**
 * A Disk with the Pools Add disk found on it, each with its members and, for a Mirror whose other side is on no added
 * Disk, its `pool-incomplete` problem; and the stored Mirrors' members it links.
 */
export interface NewDiskWithPools {
  readonly disk: NewDisk;
  readonly pools: readonly {
    readonly pool: NewPool;
    readonly members: readonly NewPoolMember[];
    readonly problem?: StoredProblem;
  }[];
  readonly links?: readonly PoolMemberLink[];
}

/**
 * Saves a Disk and its Pools in one transaction, and links the stored Mirrors' members it holds, clearing their
 * `pool-incomplete`. Throws, saving nothing, when a member to link isn't on no Disk any more.
 */
export function addDisk(db: Db, input: NewDiskWithPools, now: string): { disk: DiskRow; pools: PoolRow[] } {
  return db.transaction((tx) => {
    const disk = insertDisk(tx, input.disk, now);
    const saved = input.pools.map(({ pool, members, problem }) => insertPool(tx, pool, members, now, problem));
    for (const link of input.links ?? []) {
      if (!linkPoolMember(tx, link.poolId, link.vdevGuid, disk.id, link.device)) {
        throw new Error(`Pool ${link.poolId} has no member ${link.vdevGuid} on no disk.`);
      }
      tx.update(pools)
        .set({ problemCode: null, problemMessage: null, problemAt: null, updatedAt: now })
        .where(and(eq(pools.id, link.poolId), eq(pools.problemCode, "pool-incomplete")))
        .run();
    }
    return { disk, pools: saved };
  });
}

/** A Pool and its members. Call it inside a transaction with the Disk it sits on. */
export function insertPool(db: Executor, pool: NewPool, members: readonly NewPoolMember[], now: string, problem?: StoredProblem): PoolRow {
  const stored = problem === undefined ? {} : { problemCode: problem.code, problemMessage: problem.message, problemAt: problem.at };
  const row = db
    .insert(pools)
    .values({ ...pool, ...stored, createdAt: now, updatedAt: now })
    .returning()
    .get();
  if (members.length > 0) {
    db.insert(poolMembers)
      .values(members.map((member) => ({ ...member, poolId: pool.id })))
      .run();
  }
  return row;
}

/** Every Pool, by name. */
export function listPools(db: Db): PoolRow[] {
  return db.select().from(pools).orderBy(asc(pools.name), asc(pools.id)).all();
}

export function getPool(db: Db, id: string): PoolRow | undefined {
  return db.select().from(pools).where(eq(pools.id, id)).get();
}

/** The Pool with this GUID: a pool keeps its GUID whatever it is named (devices 0006). */
export function getPoolByGuid(db: Db, guid: string): PoolRow | undefined {
  return db.select().from(pools).where(eq(pools.guid, guid)).get();
}

/** The Pools with a member on the Disk, by name. */
export function listPoolsOnDisk(db: Db, diskId: string): PoolRow[] {
  return db
    .select()
    .from(pools)
    .where(inArray(pools.id, poolIdsOnDisk(db, diskId)))
    .orderBy(asc(pools.name), asc(pools.id))
    .all();
}

/** A subquery of the ids of the Pools with a member on the Disk, for `inArray`. */
export function poolIdsOnDisk(db: Db, diskId: string) {
  return db.select({ id: poolMembers.poolId }).from(poolMembers).where(eq(poolMembers.diskId, diskId));
}

/** The Pool's members, those on an added Disk first, by Disk id. */
export function listPoolMembers(db: Db, poolId: string): PoolMemberRow[] {
  return db
    .select()
    .from(poolMembers)
    .where(eq(poolMembers.poolId, poolId))
    .orderBy(sql`${poolMembers.diskId} IS NULL`, asc(poolMembers.diskId))
    .all();
}

/** Every pool member: how Disks and Pools link. */
export function listAllPoolMembers(db: Db): PoolMemberRow[] {
  return db.select().from(poolMembers).orderBy(asc(poolMembers.poolId), asc(poolMembers.diskId)).all();
}

/**
 * Deletes a destroyed Pool in one transaction (devices 0011): its members and retention go by cascade, and its runs
 * keep their names with no Pool. Each of its Disks left with no Pool is deleted too, its Health by cascade, so it is a
 * Disk that isn't added again. Returns the ids of the Disks deleted.
 */
export function removePool(db: Db, poolId: string): { removedDiskIds: string[] } {
  return db.transaction((tx) => {
    const diskIds = tx
      .select({ diskId: poolMembers.diskId })
      .from(poolMembers)
      .where(and(eq(poolMembers.poolId, poolId), isNotNull(poolMembers.diskId)))
      .all()
      .flatMap(({ diskId }) => (diskId === null ? [] : [diskId]));
    tx.delete(pools).where(eq(pools.id, poolId)).run();
    return { removedDiskIds: forgetDisksWithNoPool(tx, diskIds) };
  });
}

/**
 * Deletes each of these Disks that holds no Pool any more (devices 0011), its Health by cascade, so it is a USB disk
 * that isn't added again. Returns the ids of the Disks deleted, sorted.
 */
function forgetDisksWithNoPool(tx: Executor, diskIds: readonly string[]): string[] {
  const removedDiskIds = diskIds.filter(
    (diskId) => tx.select({ poolId: poolMembers.poolId }).from(poolMembers).where(eq(poolMembers.diskId, diskId)).get() === undefined,
  );
  if (removedDiskIds.length > 0) tx.delete(disks).where(inArray(disks.id, removedDiskIds)).run();
  return removedDiskIds.toSorted();
}

/** A Mirror that stays when one of its Disks is removed (devices 0013): its other side is on another added Disk. */
export interface KeptMirror {
  readonly pool: PoolRow;
  /** Its members on the Disk being removed. */
  readonly sides: readonly PoolMemberRow[];
  /** Its members on other added Disks, which it wakes from afterwards. */
  readonly otherSides: readonly PoolMemberRow[];
}

/** What Remove disk does with each Pool on the Disk (devices 0013), by name. */
export interface DiskRemoval {
  /** The Pools only on this Disk: they go from NotLost, the pools stay on the disk. */
  readonly poolsRemoved: readonly PoolRow[];
  readonly poolsKept: readonly KeptMirror[];
}

/** Which Pools on the Disk go with it and which stay (devices 0013). */
export function planDiskRemoval(db: Executor, diskId: string): DiskRemoval {
  const onDisk = db
    .select()
    .from(pools)
    .where(inArray(pools.id, db.select({ id: poolMembers.poolId }).from(poolMembers).where(eq(poolMembers.diskId, diskId))))
    .orderBy(asc(pools.name), asc(pools.id))
    .all();
  const poolsRemoved: PoolRow[] = [];
  const poolsKept: KeptMirror[] = [];
  for (const pool of onDisk) {
    const members = db.select().from(poolMembers).where(eq(poolMembers.poolId, pool.id)).all();
    const otherSides = members.filter((member) => member.diskId !== null && member.diskId !== diskId);
    if (otherSides.length === 0) poolsRemoved.push(pool);
    else poolsKept.push({ pool, sides: members.filter((member) => member.diskId === diskId), otherSides });
  }
  return { poolsRemoved, poolsKept };
}

/**
 * Forgets a removed Disk in one transaction (devices 0013): the Pools only on it go, their retention by cascade and
 * their runs kept with no Pool (devices 0011); each kept Mirror's side on it is left on no Disk, missing since now
 * unless it already was, so the Mirror wakes degraded and Add disk links the side again by its vdev GUID. Then the Disk
 * goes, its Health by cascade. Returns the ids of the Pools removed and kept, by name.
 */
export function removeDisk(db: Db, diskId: string, now: string): { poolsRemoved: string[]; poolsKept: string[] } {
  return db.transaction((tx) => {
    const { poolsRemoved, poolsKept } = planDiskRemoval(tx, diskId);
    if (poolsRemoved.length > 0) {
      tx.delete(pools)
        .where(
          inArray(
            pools.id,
            poolsRemoved.map((pool) => pool.id),
          ),
        )
        .run();
    }
    // Before the Disk row goes: a member's Disk cascades on delete.
    tx.update(poolMembers)
      .set({ diskId: null, missingSince: sql`coalesce(${poolMembers.missingSince}, ${now})` })
      .where(eq(poolMembers.diskId, diskId))
      .run();
    tx.delete(disks).where(eq(disks.id, diskId)).run();
    return { poolsRemoved: poolsRemoved.map((pool) => pool.id), poolsKept: poolsKept.map(({ pool }) => pool.id) };
  });
}

/** What became of the Disk of a member that left its Pool; both null when the member was on no Disk. */
export interface RemovedMember {
  readonly disk: { readonly id: string; readonly label: string } | null;
  readonly fate: "kept" | "forgotten" | null;
}

/**
 * Deletes one member of a Pool, as a Mirror's side ZFS detached once a replace's resilver ended, in one transaction:
 * its Disk is forgotten when it then holds no Pool, and kept otherwise (devices 0011). Returns undefined when the Pool
 * has no member with this vdev GUID.
 */
export function removePoolMember(db: Db, poolId: string, vdevGuid: string): RemovedMember | undefined {
  return db.transaction((tx) => {
    const ofMember = and(eq(poolMembers.poolId, poolId), eq(poolMembers.vdevGuid, vdevGuid));
    const member = tx.select().from(poolMembers).where(ofMember).get();
    if (member === undefined) return undefined;
    const disk = member.diskId === null ? undefined : tx.select().from(disks).where(eq(disks.id, member.diskId)).get();
    tx.delete(poolMembers).where(ofMember).run();
    if (disk === undefined) return { disk: null, fate: null };
    const forgotten = forgetDisksWithNoPool(tx, [disk.id]).length > 0;
    return { disk: { id: disk.id, label: disk.label }, fate: forgotten ? "forgotten" : "kept" };
  });
}

/**
 * "<pool>'s other disk is lost" (devices 0007): sets `missing_since` on the Pool's member with this vdev GUID that is on
 * no Disk, so the Pool wakes degraded without it. Returns false, changing nothing, for any other member.
 */
export function markMemberLost(db: Executor, poolId: string, vdevGuid: string, now: string): boolean {
  return (
    db
      .update(poolMembers)
      .set({ missingSince: now })
      .where(
        and(
          eq(poolMembers.poolId, poolId),
          eq(poolMembers.vdevGuid, vdevGuid),
          isNull(poolMembers.diskId),
          isNull(poolMembers.missingSince),
        ),
      )
      .run().changes > 0
  );
}

/**
 * Fills a member's device facts a wake read from the host (devices 0006): all of them while still unknown (a migrated
 * Pool's first wake), else only a partition number that changed. Returns whether the member changed.
 */
export function fillPoolMember(db: Db, poolId: string, diskId: string, device: MemberDevice): boolean {
  return db.transaction((tx) => {
    const ofMember = and(eq(poolMembers.poolId, poolId), eq(poolMembers.diskId, diskId));
    const filled = tx
      .update(poolMembers)
      .set(device)
      .where(and(ofMember, isNull(poolMembers.vdevGuid)))
      .run().changes;
    if (filled > 0) return true;
    return (
      tx
        .update(poolMembers)
        .set({ partitionNumber: device.partitionNumber })
        .where(and(ofMember, sql`${poolMembers.partitionNumber} IS NOT ${device.partitionNumber}`))
        .run().changes > 0
    );
  });
}

/**
 * Gives the member with this vdev GUID, stored on no Disk, that Disk and its device facts (devices 0006): a Mirror's
 * other side, once its Disk is added or found added. Returns whether a member was linked.
 */
export function linkPoolMember(
  db: Executor,
  poolId: string,
  vdevGuid: string,
  diskId: string,
  device: Omit<MemberDevice, "vdevGuid">,
): boolean {
  return (
    db
      .update(poolMembers)
      .set({ diskId, ...device })
      .where(and(eq(poolMembers.poolId, poolId), eq(poolMembers.vdevGuid, vdevGuid), isNull(poolMembers.diskId)))
      .run().changes > 0
  );
}

/** Adds a member to a stored Pool: a migrated Pool's other side, found at its first wake (devices 0006). */
export function addPoolMember(db: Executor, poolId: string, member: NewPoolMember): void {
  db.insert(poolMembers)
    .values({ ...member, poolId })
    .run();
}

/** A migrated Pool that turned out to be a Mirror (devices 0006). */
export function setPoolLayout(db: Executor, poolId: string, layout: PoolLayoutValue, now: string): void {
  db.update(pools).set({ layout, updatedAt: now }).where(eq(pools.id, poolId)).run();
}

/**
 * Records that the Pool was imported without this member (devices 0007). A member already missing keeps the time it
 * was first missed. Returns whether it changed.
 */
export function markMemberMissing(db: Executor, poolId: string, vdevGuid: string, since: string): boolean {
  return (
    db
      .update(poolMembers)
      .set({ missingSince: since })
      .where(and(eq(poolMembers.poolId, poolId), eq(poolMembers.vdevGuid, vdevGuid), isNull(poolMembers.missingSince)))
      .run().changes > 0
  );
}

/** Clears every member's `missing_since`, once a resilver brought the Pool back in step (devices 0007). */
export function clearMembersMissing(db: Executor, poolId: string): boolean {
  return (
    db
      .update(poolMembers)
      .set({ missingSince: null })
      .where(and(eq(poolMembers.poolId, poolId), isNotNull(poolMembers.missingSince)))
      .run().changes > 0
  );
}

/** The labels of the Pool's added Disks, by label, joined with ", ": what a run copies as its `disk_label`. */
export function poolDiskLabels(db: Db, poolId: string): string {
  return db
    .select({ label: disks.label })
    .from(poolMembers)
    .innerJoin(disks, eq(disks.id, poolMembers.diskId))
    .where(eq(poolMembers.poolId, poolId))
    .orderBy(asc(sql`lower(${disks.label})`), asc(disks.id))
    .all()
    .map((row) => row.label)
    .join(", ");
}

/** The name the Pool was last imported under: a pool renamed outside NotLost keeps its GUID (devices 0001). */
export function recordPoolName(db: Db, id: string, name: string, now: string): void {
  db.update(pools).set({ name, updatedAt: now }).where(eq(pools.id, id)).run();
}

/** The Pool's own problem (devices 0006): import, export and locking. */
export function setPoolProblem(db: Db, id: string, problem: StoredProblem): void {
  db.update(pools).set({ problemCode: problem.code, problemMessage: problem.message, problemAt: problem.at }).where(eq(pools.id, id)).run();
}

export function clearPoolProblem(db: Db, id: string): void {
  db.update(pools).set({ problemCode: null, problemMessage: null, problemAt: null }).where(eq(pools.id, id)).run();
}

export function recordPoolSpace(db: Db, id: string, space: StoredSpace): void {
  db.update(pools)
    .set({ sizeBytes: space.sizeBytes, allocatedBytes: space.allocatedBytes, spaceAt: space.at })
    .where(eq(pools.id, id))
    .run();
}

/** The Pool's policy; null when there is no such Pool. A new Pool keeps 7 days, 4 weeks, 6 months and 0 years. */
export function getPoolRetention(db: Db, id: string): StoredRetention | null {
  const row = db
    .select({ days: pools.retentionDays, weeks: pools.retentionWeeks, months: pools.retentionMonths, years: pools.retentionYears })
    .from(pools)
    .where(eq(pools.id, id))
    .get();
  return row ?? null;
}

/** The server validates the policy first (counts 0–999, at least one 1 or more). */
export function savePoolRetention(db: Db, id: string, policy: StoredRetention): void {
  db.update(pools)
    .set({ retentionDays: policy.days, retentionWeeks: policy.weeks, retentionMonths: policy.months, retentionYears: policy.years })
    .where(eq(pools.id, id))
    .run();
}

/** The datasets' own policies of a Pool, by path. */
export function listDatasetRetention(db: Db, poolId: string): StoredDatasetRetention[] {
  return db
    .select()
    .from(datasetRetention)
    .where(eq(datasetRetention.poolId, poolId))
    .orderBy(asc(datasetRetention.datasetPath))
    .all()
    .map((row) => ({
      datasetPath: row.datasetPath,
      policy: { days: row.days, weeks: row.weeks, months: row.months, years: row.years },
    }));
}

/** Sets a dataset's own policy, or with null removes it so the dataset uses its parent's. The server validates first. */
export function saveDatasetRetention(db: Db, poolId: string, datasetPath: string, policy: StoredRetention | null, now: string): void {
  if (policy === null) {
    db.delete(datasetRetention)
      .where(and(eq(datasetRetention.poolId, poolId), eq(datasetRetention.datasetPath, datasetPath)))
      .run();
    return;
  }
  db.insert(datasetRetention)
    .values({ poolId, datasetPath, ...policy, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: [datasetRetention.poolId, datasetRetention.datasetPath],
      set: { ...policy, updatedAt: now },
    })
    .run();
}

/**
 * The dataset at the path and those below it, matched by path parts: `docs` matches `docs` and `docs/a`, never
 * `docs-old`. Compares the leading characters instead of LIKE, so `_` and `%` in a name are plain characters.
 */
function atOrBelow(path: string) {
  const prefix = `${path}/`;
  return sql`(${datasetRetention.datasetPath} = ${path} OR substr(${datasetRetention.datasetPath}, 1, length(${prefix})) = ${prefix})`;
}

/**
 * Moves the policies of a renamed dataset and those below it to the new path (devices 0008). Any row already at the
 * new path or below it is stale, as no dataset was there, and is replaced. Paths are below the pool. Returns how many
 * rows moved.
 */
export function moveDatasetRetention(db: Db, poolId: string, fromPath: string, toPath: string, now: string): number {
  if (fromPath === toPath) {
    return 0;
  }
  return db.transaction((tx) => {
    const moving = tx
      .select()
      .from(datasetRetention)
      .where(and(eq(datasetRetention.poolId, poolId), atOrBelow(fromPath)))
      .all();
    tx.delete(datasetRetention)
      .where(and(eq(datasetRetention.poolId, poolId), atOrBelow(fromPath)))
      .run();
    tx.delete(datasetRetention)
      .where(and(eq(datasetRetention.poolId, poolId), atOrBelow(toPath)))
      .run();
    if (moving.length > 0) {
      tx.insert(datasetRetention)
        .values(moving.map((row) => ({ ...row, datasetPath: toPath + row.datasetPath.slice(fromPath.length), updatedAt: now })))
        .run();
    }
    return moving.length;
  });
}

/** Deletes the policies of a destroyed dataset and those below it (devices 0008). Returns how many went. */
export function deleteDatasetRetention(db: Db, poolId: string, path: string): number {
  return db
    .delete(datasetRetention)
    .where(and(eq(datasetRetention.poolId, poolId), atOrBelow(path)))
    .run().changes;
}
