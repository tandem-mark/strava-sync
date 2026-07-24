import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Club-feed activities we've noticed but not yet posted. Posting waits until
 * an activity has been visible for 30+ minutes, giving runners time to edit
 * the default Strava title before it lands (immutably) in Slack.
 */
export const seenActivitiesTable = pgTable("seen_activities", {
  fingerprint: text("fingerprint").primaryKey(),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export type SeenActivityRow = typeof seenActivitiesTable.$inferSelect;
