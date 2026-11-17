import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

/** Separate cursors let healthy runners progress when another account is unavailable. */
export const syncStateTable = pgTable("sync_state", {
  key: text("key").primaryKey(),
  completedThrough: timestamp("completed_through", { withTimezone: true }),
  retryAfter: timestamp("retry_after", { withTimezone: true }),
});
