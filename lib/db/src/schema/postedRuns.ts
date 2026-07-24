import {
  pgTable,
  serial,
  text,
  integer,
  doublePrecision,
  timestamp,
} from "drizzle-orm/pg-core";

export const postedRunsTable = pgTable("posted_runs", {
  id: serial("id").primaryKey(),
  fingerprint: text("fingerprint").notNull().unique(),
  athleteName: text("athlete_name").notNull(),
  activityName: text("activity_name").notNull(),
  activityType: text("activity_type").notNull(),
  distanceMeters: doublePrecision("distance_meters").notNull(),
  movingTimeSeconds: integer("moving_time_seconds").notNull(),
  elapsedTimeSeconds: integer("elapsed_time_seconds").notNull(),
  elevationGainMeters: doublePrecision("elevation_gain_meters").notNull(),
  source: text("source").notNull().default("poll"),
  stravaActivityId: text("strava_activity_id"),
  polyline: text("polyline"),
  startDate: timestamp("start_date", { withTimezone: true }),
  postedAt: timestamp("posted_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export type PostedRunRow = typeof postedRunsTable.$inferSelect;
