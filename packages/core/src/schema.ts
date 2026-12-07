import { sql } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

/** Facts about the database itself, as key and value. The feature tables are added by the Tasks that need them. */
export const schemaInfo = sqliteTable("schema_info", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

/** The one admin account: a single row with `id = 1`. No password hash means no password is set yet. */
export const admin = sqliteTable(
  "admin",
  {
    id: integer("id").primaryKey(),
    passwordHash: text("password_hash"),
    passwordChangedAt: text("password_changed_at"),
    failedSignIns: integer("failed_sign_ins").notNull().default(0),
    pausedUntil: text("paused_until"),
  },
  (table) => [check("admin_single_row", sql`${table.id} = 1`)],
);

/** Server-side sessions. Only the SHA-256 of the cookie's token is stored. Times are ISO UTC. */
export const sessions = sqliteTable("sessions", {
  id: text("id").primaryKey(),
  tokenHash: text("token_hash").notNull().unique(),
  createdAt: text("created_at").notNull(),
  lastSeenAt: text("last_seen_at").notNull(),
});

/** The append-only audit log. Database triggers refuse UPDATE and DELETE (see the migration). */
export const auditEntries = sqliteTable(
  "audit_entries",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    at: text("at").notNull(),
    who: text("who").notNull(),
    action: text("action").notNull(),
    // No foreign key: an entry outlives its disk.
    diskId: text("disk_id"),
    diskName: text("disk_name"),
    result: text("result").notNull(),
    detail: text("detail").notNull(),
  },
  (table) => [index("audit_entries_at_index").on(table.at), index("audit_entries_disk_at_index").on(table.diskId, table.at)],
);

/**
 * A backup disk. The USB columns are the device's fingerprint parts (devices 0001); `usb_port` is the sysfs bus
 * id it was last seen on, such as `2-1.3`. The pool columns are filled when the disk is added. The problem and
 * space columns are the last known facts; the live power state is never stored (devices 0002).
 */
export const disks = sqliteTable(
  "disks",
  {
    id: text("id").primaryKey(),
    label: text("label").notNull(),
    usbVendor: text("usb_vendor").notNull(),
    usbProduct: text("usb_product").notNull(),
    usbSerial: text("usb_serial").notNull(),
    usbPort: text("usb_port").notNull(),
    usbModel: text("usb_model"),
    sizeBytes: integer("size_bytes"),
    poolName: text("pool_name"),
    poolGuid: text("pool_guid"),
    sleepWhenIdle: integer("sleep_when_idle", { mode: "boolean" }).notNull().default(true),
    lastWokenAt: text("last_woken_at"),
    problemCode: text("problem_code"),
    problemMessage: text("problem_message"),
    problemAt: text("problem_at"),
    poolSizeBytes: integer("pool_size_bytes"),
    poolAllocatedBytes: integer("pool_allocated_bytes"),
    spaceAt: text("space_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("disks_pool_guid_index").on(table.poolGuid),
    uniqueIndex("disks_fingerprint_index")
      .on(table.usbVendor, table.usbProduct, table.usbSerial)
      .where(sql`${table.usbSerial} <> ''`),
    uniqueIndex("disks_label_index").on(sql`lower(${table.label})`),
  ],
);

/**
 * An SMB share. `address` is the UNC path `//server/share`. The password is stored as a secret blob bound to
 * `id`, `address` and `username` (see docs/platform/helper-spec.md), so changing either needs the password again.
 */
export const smbShares = sqliteTable("smb_shares", {
  id: text("id").primaryKey(),
  address: text("address").notNull(),
  username: text("username").notNull(),
  encryptedPassword: text("encrypted_password").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});
