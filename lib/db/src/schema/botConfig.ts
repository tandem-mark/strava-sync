import {
  pgTable,
  integer,
  text,
  boolean,
  timestamp,
} from "drizzle-orm/pg-core";

export const botConfigTable = pgTable("bot_config", {
  id: integer("id").primaryKey().default(1),
  stravaClubId: text("strava_club_id"),
  stravaClubName: text("strava_club_name"),
  slackChannelId: text("slack_channel_id"),
  slackChannelName: text("slack_channel_name"),
  runsOnly: boolean("runs_only").notNull().default(true),
  pollingEnabled: boolean("polling_enabled").notNull().default(true),
  pollIntervalMinutes: integer("poll_interval_minutes").notNull().default(5),
  lastPollAt: timestamp("last_poll_at", { withTimezone: true }),
  lastPollError: text("last_poll_error"),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export type BotConfigRow = typeof botConfigTable.$inferSelect;
