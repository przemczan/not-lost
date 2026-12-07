import { sqliteTable, text } from "drizzle-orm/sqlite-core";

/** Facts about the database itself, as key and value. The feature tables are added by the Tasks that need them. */
export const schemaInfo = sqliteTable("schema_info", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});
