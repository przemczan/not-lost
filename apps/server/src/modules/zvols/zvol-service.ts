import {
  isZvolSize,
  type CreateZvolBody,
  type DestroyGoes,
  type DestroyZvolBody,
  type ResizeZvolBody,
  type ZvolErrorCode,
} from "@notlost/contracts";
import { deleteDatasetRetention, poolDiskLabels, type Database, type Db } from "@notlost/core";
import type { HelperClient } from "../../helper/index.ts";
import type { AuditLog } from "../audit/audit-log.ts";
import { poolAuditSubject } from "../audit/pool-subject.ts";
import { formatBytes } from "../datasets/bytes.ts";
import { commandRan } from "../datasets/errors.ts";
import type { AwakePool, DatasetChangeOptions, DiskDevices } from "../disks/index.ts";
import { isWithin, readPoolDatasets } from "../snapshots/listing.ts";
import { pathOf } from "../snapshots/retention.ts";
import { toZvolError } from "./errors.ts";
import { ZvolError, type ZvolService } from "./types.ts";

export interface ZvolServiceOptions {
  readonly database: Database;
  readonly helper: HelperClient;
  readonly disks: Pick<DiskDevices, "changePoolDatasets">;
  readonly audit: Pick<AuditLog, "record">;
}

/** `services.zvols` (devices 0010). */
export function createZvolService(options: ZvolServiceOptions): ZvolService {
  return new Zvols(options);
}

class Zvols implements ZvolService {
  readonly #db: Db;
  readonly #helper: HelperClient;
  readonly #disks: ZvolServiceOptions["disks"];
  readonly #audit: ZvolServiceOptions["audit"];

  constructor(options: ZvolServiceOptions) {
    this.#db = options.database.db;
    this.#helper = options.helper;
    this.#disks = options.disks;
    this.#audit = options.audit;
  }

  async create(poolId: string, body: CreateZvolBody): Promise<void> {
    // The helper's `InvalidArguments` for a create is a pool's own name, which is taken by the pool itself.
    await this.#change(poolId, { refusedBy: "nothing" }, "name-taken", async (pool) => {
      if (body.name === pool.poolName) throw new ZvolError("name-taken", `${body.name} is the pool's own name.`);
      requireInPool(body.name, pool);
      requireSize(body.sizeBytes);
      await this.#helper.call("zvol.create", { zvol: body.name, sizeBytes: body.sizeBytes, sparse: body.sparse });
    });
  }

  async resize(poolId: string, body: ResizeZvolBody): Promise<void> {
    const { zvol, sizeBytes, confirmation } = body;
    // A shrink is refused by a run or a browse session, a grow never: the size listed now tells which it is. When it
    // can't (no such zvol, or a filesystem), the helper decides, and a confirmation sent says it is meant as a shrink.
    const shrink = await this.#change(poolId, { refusedBy: "nothing" }, "not-a-zvol", async (pool) => {
      requireInPool(zvol, pool);
      requireSize(sizeBytes);
      const row = (await readPoolDatasets(this.#helper, pool.poolName)).find((candidate) => candidate.name === zvol);
      const sizeBytesNow = row?.sizeBytes ?? null;
      return sizeBytesNow === null ? confirmation !== undefined : sizeBytes < sizeBytesNow;
    });
    const options: DatasetChangeOptions = shrink ? { refusedBy: "runs-and-browsing", ...endBrowsing(body) } : { refusedBy: "nothing" };
    await this.#change(poolId, options, "not-a-zvol", async (pool) => {
      const audited = { pool, zvol, confirmationId: confirmation?.id };
      let answer;
      try {
        answer = await this.#helper.call("zvol.resize", { zvol, sizeBytes, ...(confirmation === undefined ? {} : { confirmation }) });
      } catch (error) {
        // A refusal before any command writes no entry; a shrink whose command failed or timed out does.
        if (shrink && commandRan(error))
          this.#auditShrink({ ...audited, sizeBytesBefore: null, sizeBytesAfter: sizeBytes, failed: error.message });
        throw error;
      }
      const message = answer.message ?? `${zvol} could not be resized.`;
      // The helper's answer tells a shrink for certain: the size it had before the command.
      if (sizeBytes < answer.sizeBytesBefore) {
        // On a failure the helper answers the size it still has as after: the entry names the size asked for.
        this.#auditShrink({
          ...audited,
          sizeBytesBefore: answer.sizeBytesBefore,
          sizeBytesAfter: sizeBytes,
          failed: answer.ok ? null : message,
        });
      }
      if (!answer.ok) throw new ZvolError("zfs-failed", message);
    });
  }

  async destroy(poolId: string, body: DestroyZvolBody): Promise<void> {
    const { zvol, confirmation } = body;
    await this.#change(poolId, { refusedBy: "runs-and-browsing", ...endBrowsing(body) }, "not-a-zvol", async (pool) => {
      requireInPool(zvol, pool);
      const audited = { pool, zvol, confirmationId: confirmation.id };
      let answer;
      try {
        answer = await this.#helper.call("zvol.destroy", { zvol, confirmation });
      } catch (error) {
        // A refusal before any command writes no entry; a command that failed or timed out does.
        if (commandRan(error)) this.#auditDestroy({ ...audited, outcome: { ok: false, message: error.message, goes: null } });
        throw error;
      }
      if (!answer.ok) {
        const message = answer.message ?? `${zvol} could not be destroyed.`;
        this.#auditDestroy({ ...audited, outcome: { ok: false, message, goes: answer.goes } });
        throw new ZvolError("zfs-failed", message);
      }
      deleteDatasetRetention(this.#db, poolId, pathOf(zvol, pool.poolName));
      this.#auditDestroy({ ...audited, outcome: { ok: true, goes: answer.goes, reclaimBytes: answer.reclaimBytes } });
    });
  }

  /** The `zvol-destroy` entry: the Pool and its Disks, the full name, what went, the confirmation and the outcome. */
  #auditDestroy(entry: {
    readonly pool: AwakePool;
    readonly zvol: string;
    readonly confirmationId: string;
    readonly outcome: DestroyOutcome;
  }): void {
    const { pool, zvol, confirmationId, outcome } = entry;
    const where = this.#where(pool);
    const confirmation = confirmationNote(confirmationId);
    const detail = outcome.ok
      ? `Destroyed zvol ${zvol} ${where}: ${snapshotsGone(outcome.goes)}, ${formatBytes(outcome.reclaimBytes)} freed.${confirmation}`
      : `Destroying zvol ${zvol} ${where} failed: ${outcome.message}${outcome.goes === null ? "" : ` It was to take ${snapshotsGone(outcome.goes)}.`}${confirmation}`;
    this.#record("zvol-destroy", pool, outcome.ok, detail);
  }

  /**
   * The `zvol-shrink` entry: the Pool and its Disks, the full name, the sizes before and after, the confirmation and,
   * on a failure, the host's message. `sizeBytesBefore` is null when the helper's answer never came.
   */
  #auditShrink(entry: {
    readonly pool: AwakePool;
    readonly zvol: string;
    readonly confirmationId: string | undefined;
    readonly sizeBytesBefore: number | null;
    readonly sizeBytesAfter: number;
    readonly failed: string | null;
  }): void {
    const { pool, zvol, confirmationId, sizeBytesBefore, sizeBytesAfter, failed } = entry;
    const sizes = `${sizeBytesBefore === null ? "" : `from ${formatBytes(sizeBytesBefore)} `}to ${formatBytes(sizeBytesAfter)}`;
    const confirmation = confirmationNote(confirmationId);
    const detail =
      failed === null
        ? `Shrank zvol ${zvol} ${this.#where(pool)} ${sizes}.${confirmation}`
        : `Shrinking zvol ${zvol} ${this.#where(pool)} ${sizes} failed: ${failed}${confirmation}`;
    this.#record("zvol-shrink", pool, failed === null, detail);
  }

  #where(pool: AwakePool): string {
    const labels = poolDiskLabels(this.#db, pool.poolId);
    return `on pool ${pool.poolName}${labels === "" ? "" : ` (${labels})`}`;
  }

  #record(action: "zvol-destroy" | "zvol-shrink", pool: AwakePool, succeeded: boolean, detail: string): void {
    this.#audit.record({
      action,
      ...poolAuditSubject(this.#db, { id: pool.poolId, name: pool.poolName }),
      result: succeeded ? "succeeded" : "failed",
      detail,
    });
  }

  /** A change on the Pool's queue; whatever it throws comes out as a `ZvolError`. */
  async #change<T>(
    poolId: string,
    options: DatasetChangeOptions,
    invalidArguments: ZvolErrorCode,
    work: (pool: AwakePool) => Promise<T>,
  ): Promise<T> {
    let name: string | null = null;
    try {
      return await this.#disks.changePoolDatasets(poolId, options, async (pool) => {
        name = pool.poolName;
        return await work(pool);
      });
    } catch (error) {
      throw toZvolError(error, name, invalidArguments);
    }
  }
}

type DestroyOutcome =
  | { readonly ok: true; readonly goes: DestroyGoes; readonly reclaimBytes: number }
  /** `goes` is null when the helper's answer never came, as after a timeout. */
  | { readonly ok: false; readonly message: string; readonly goes: DestroyGoes | null };

function endBrowsing(body: { readonly endBrowsing?: boolean | undefined }): { readonly endBrowsing?: true } {
  return body.endBrowsing === true ? { endBrowsing: true } : {};
}

/** A name outside the Pool is no zvol of the Pool's (and no filesystem to hold a new one): `not-found`. */
function requireInPool(zvol: string, pool: AwakePool): void {
  if (!isWithin(zvol, pool.poolName)) throw new ZvolError("not-found", `${zvol} is not in pool ${pool.poolName}.`);
}

/** The helper is the authority on a size; this answers the plain case without asking it. */
function requireSize(sizeBytes: number): void {
  if (!isZvolSize(sizeBytes))
    throw new ZvolError("invalid-size", `${sizeBytes} bytes isn't a zvol size: a whole number of MiB, at least 1 MiB.`);
}

/** " Confirmation <id>.", or nothing when the request had none. */
const confirmationNote = (id: string | undefined): string => (id === undefined ? "" : ` Confirmation ${id}.`);

/** "1 snapshot", "3 snapshots": what goes with the zvol. */
const snapshotsGone = (goes: DestroyGoes): string => `${goes.snapshots.length} ${goes.snapshots.length === 1 ? "snapshot" : "snapshots"}`;
