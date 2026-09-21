import { and, eq } from "drizzle-orm";
import { db, weeklyLeaderboardTestSendClaimsTable } from "@workspace/db";
import { logger } from "../lib/logger";
import { getSlackToken, postSlackMessage } from "../lib/slack";
import {
  buildWeeklyLeaderboardMessage,
  collectWeeklyActivities,
  getCurrentWeeklyWindow,
} from "./weeklyLeaderboard";

export const WEEKLY_LEADERBOARD_TEST_CHANNEL_ID = "C0AMCRPF6H4";

export async function claimWeeklyLeaderboardTestSend(
  requestId: string,
  requestedAt: Date,
): Promise<boolean> {
  const inserted = await db
    .insert(weeklyLeaderboardTestSendClaimsTable)
    .values({ requestId, requestedAt, status: "sending" })
    .onConflictDoNothing({
      target: weeklyLeaderboardTestSendClaimsTable.requestId,
    })
    .returning();
  return inserted.length === 1;
}

async function markTestSendSent(
  requestId: string,
  sentAt = new Date(),
): Promise<void> {
  await db
    .update(weeklyLeaderboardTestSendClaimsTable)
    .set({ status: "sent", sentAt, error: null })
    .where(
      and(
        eq(weeklyLeaderboardTestSendClaimsTable.requestId, requestId),
        eq(weeklyLeaderboardTestSendClaimsTable.status, "sending"),
      ),
    );
}

async function markTestSendAmbiguous(
  requestId: string,
  error: string,
): Promise<void> {
  await db
    .update(weeklyLeaderboardTestSendClaimsTable)
    .set({ status: "ambiguous", error: error.slice(0, 1000) })
    .where(
      and(
        eq(weeklyLeaderboardTestSendClaimsTable.requestId, requestId),
        eq(weeklyLeaderboardTestSendClaimsTable.status, "sending"),
      ),
    );
}

export type WeeklyLeaderboardTestSendResult =
  | { status: "sent"; requestId: string; weekKey: string }
  | { status: "already-claimed"; requestId: string }
  | { status: "no-window"; requestId: string };

export async function runWeeklyLeaderboardTestSend(options: {
  requestId: string;
  requestedAt: Date;
  now?: Date;
}): Promise<WeeklyLeaderboardTestSendResult> {
  if (process.env.NODE_ENV !== "production") {
    throw new Error("Weekly leaderboard test sends are production-only");
  }

  const claimed = await claimWeeklyLeaderboardTestSend(
    options.requestId,
    options.requestedAt,
  );
  if (!claimed) {
    return { status: "already-claimed", requestId: options.requestId };
  }

  const window = getCurrentWeeklyWindow(options.now ?? new Date());
  if (!window) {
    await markTestSendAmbiguous(options.requestId, "No current weekly window");
    return { status: "no-window", requestId: options.requestId };
  }

  try {
    const slackToken = await getSlackToken();
    if (!slackToken) throw new Error("Slack is not connected");
    const collection = await collectWeeklyActivities(window);
    const message = buildWeeklyLeaderboardMessage(
      collection.runners,
      window,
      collection.failures,
    );
    await postSlackMessage(
      slackToken,
      WEEKLY_LEADERBOARD_TEST_CHANNEL_ID,
      message.text,
      message.blocks,
    );
    await markTestSendSent(options.requestId);
    return {
      status: "sent",
      requestId: options.requestId,
      weekKey: window.weekKey,
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    try {
      await markTestSendAmbiguous(options.requestId, reason);
    } catch (markError) {
      logger.error(
        { requestId: options.requestId, err: markError },
        "Could not mark weekly leaderboard test send ambiguous",
      );
    }
    logger.error(
      { requestId: options.requestId, err: error },
      "Weekly leaderboard test delivery is ambiguous and will not be retried",
    );
    throw error;
  }
}