import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const stravaAthletesTable = pgTable("strava_athletes", {
  athleteId: text("athlete_id").primaryKey(),
  name: text("name").notNull(),
  accessToken: text("access_token").notNull(),
  refreshToken: text("refresh_token").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  authorizedAt: timestamp("authorized_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export type StravaAthleteRow = typeof stravaAthletesTable.$inferSelect;
