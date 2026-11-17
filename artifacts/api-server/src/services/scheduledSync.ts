import { eq } from "drizzle-orm";
import { db, syncStateTable } from "@workspace/db";
import { withSyncLock, assertSyncActive } from "../lib/syncExecution";
import { checkStravaCooldown } from "../lib/stravaRateLimit";
import { getBotConfig } from "./config";
import { pollClubActivities } from "./poller";
import { runWeeklyLeaderboard } from "./weeklyLeaderboard";
import { logger } from "../lib/logger";

export async function runScheduledSync() {
  return withSyncLock(async () => {
    const config = await getBotConfig();
    if (!config.slackChannelId) return { status: "paused" };
    const now = new Date();
    const [last] = await db.select().from(syncStateTable)
      .where(eq(syncStateTable.key, "scheduler"));
    const interval = Math.min(60, Math.max(2, config.pollIntervalMinutes)) * 60_000;
    if (last?.completedThrough && now.getTime() - last.completedThrough.getTime() < interval - 30_000) {
      return { status: "not-due" };
    }
    await checkStravaCooldown();
    // Recap first: once claimed, subsequent calls short-circuit before collecting feeds.
    const weekly = await runWeeklyLeaderboard();
    assertSyncActive();
    // Pausing run sync must not disable the independently scheduled weekly recap.
    if (!config.pollingEnabled) return { status: "paused", weekly: weekly.status };
    const runs = await pollClubActivities();
    await db.insert(syncStateTable).values({ key: "scheduler", completedThrough: now })
      .onConflictDoUpdate({ target: syncStateTable.key, set: { completedThrough: now } });
    logger.info({ ...runs, weekly: weekly.status }, "External scheduler sync completed");
    return { status: "completed", checked: runs.checked, posted: runs.posted, weekly: weekly.status };
  });
}
