import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * One-time claims for operator-triggered leaderboard test sends.
 *
 * A claim is never retried once inserted. A process failure after Slack accepts
 * a message is indistinguishable from a failed delivery, so both "sending" and
 * "ambiguous" remain terminal for the signed request ID.
 */
export const weeklyLeaderboardTestSendClaimsTable = pgTable(
  "weekly_leaderboard_test_send_claims",
  {
    requestId: text("request_id").primaryKey(),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull(),
    status: text("status").notNull().default("sending"),
    claimedAt: timestamp("claimed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    error: text("error"),
  },
);

export type WeeklyLeaderboardTestSendClaimRow =
  typeof weeklyLeaderboardTestSendClaimsTable.$inferSelect;