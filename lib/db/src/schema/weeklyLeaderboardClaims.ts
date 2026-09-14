import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Durable send claims for the Monday leaderboard.
 *
 * A row is inserted before contacting Slack.  "sending" is intentionally not
 * treated as retryable: if the process dies after Slack accepted a request but
 * before this row is marked "sent", sending again could duplicate the
 * leaderboard.  Operators can inspect an "ambiguous" row and decide how to
 * reconcile it with Slack.
 */
export const weeklyLeaderboardClaimsTable = pgTable(
  "weekly_leaderboard_claims",
  {
    weekKey: text("week_key").primaryKey(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    windowEnd: timestamp("window_end", { withTimezone: true }).notNull(),
    status: text("status").notNull().default("sending"),
    claimedAt: timestamp("claimed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    error: text("error"),
  },
);

export type WeeklyLeaderboardClaimRow =
  typeof weeklyLeaderboardClaimsTable.$inferSelect;