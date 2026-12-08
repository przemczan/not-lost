import { and, asc, eq, notInArray } from "drizzle-orm";
import type { Db, Executor } from "./database.ts";
import { poolAdditions, type PoolAdditionStepValue, type StoredExportedPool, type StoredPoolAdditionSpace } from "./schema.ts";

export type PoolAdditionRow = typeof poolAdditions.$inferSelect;

/** An Add a pool as it starts: at `exporting`, with the Pools it exports recorded before the first export. */
export interface NewPoolAddition {
  readonly id: string;
  readonly diskId: string;
  readonly space: StoredPoolAdditionSpace;
  readonly poolName: string;
  readonly exportedPools: readonly StoredExportedPool[];
}

/** What a step changes on an addition; the columns left out stay. */
export interface PoolAdditionChange {
  readonly step?: PoolAdditionStepValue;
  readonly exportedPools?: readonly StoredExportedPool[];
  readonly poolId?: string;
  readonly error?: { readonly code: string; readonly message: string };
}

const finished: PoolAdditionStepValue[] = ["done", "failed"];

export function insertPoolAddition(db: Db, addition: NewPoolAddition, now: string): PoolAdditionRow {
  return db
    .insert(poolAdditions)
    .values({ ...addition, exportedPools: [...addition.exportedPools], step: "exporting", startedAt: now, updatedAt: now })
    .returning()
    .get();
}

export function getPoolAddition(db: Db, id: string): PoolAdditionRow | undefined {
  return db.select().from(poolAdditions).where(eq(poolAdditions.id, id)).get();
}

export function updatePoolAddition(db: Executor, id: string, change: PoolAdditionChange, now: string): void {
  db.update(poolAdditions)
    .set({
      ...(change.step === undefined ? {} : { step: change.step }),
      ...(change.exportedPools === undefined ? {} : { exportedPools: [...change.exportedPools] }),
      ...(change.poolId === undefined ? {} : { poolId: change.poolId }),
      ...(change.error === undefined ? {} : { errorCode: change.error.code, errorMessage: change.error.message }),
      updatedAt: now,
    })
    .where(eq(poolAdditions.id, id))
    .run();
}

/** The additions neither `done` nor `failed`, oldest first; only those of the Disk when one is given. */
export function listUnfinishedPoolAdditions(db: Db, diskId?: string): PoolAdditionRow[] {
  const unfinished = notInArray(poolAdditions.step, finished);
  return db
    .select()
    .from(poolAdditions)
    .where(diskId === undefined ? unfinished : and(unfinished, eq(poolAdditions.diskId, diskId)))
    .orderBy(asc(poolAdditions.startedAt))
    .all();
}
