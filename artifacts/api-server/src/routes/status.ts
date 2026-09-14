import { Router, type IRouter } from "express";
import { sql } from "drizzle-orm";
import { db, postedRunsTable } from "@workspace/db";
import { getBotConfig } from "../services/config";
import { getStravaToken } from "../lib/strava";
import { hasStoredAthleteAuthorization } from "../lib/stravaAthletes";
import { getSlackToken } from "../lib/slack";
import {
  getActivityReadStatus,
  pollClubActivities,
} from "../services/poller";

const router: IRouter = Router();

router.get("/status", async (_req, res) => {
  const activityReadStatus = getActivityReadStatus();
  const [config, stravaToken, storedAthleteAuthorization, slackToken, stats] =
    await Promise.all([
      getBotConfig(),
      getStravaToken(),
      hasStoredAthleteAuthorization(),
      getSlackToken(),
      db
        .select({
          total: sql<number>`count(*)::int`,
          lastPostAt: sql<string | null>`max(${postedRunsTable.postedAt})`,
        })
        .from(postedRunsTable),
    ]);
  res.json({
    stravaConnected: !!stravaToken || storedAthleteAuthorization,
    slackConnected: !!slackToken,
    // Club selection is retained in configuration for history and backwards
    // compatibility, but direct polling only needs a Slack destination.
    configured: !!config.slackChannelId,
    pollingEnabled: config.pollingEnabled,
    pollIntervalMinutes: config.pollIntervalMinutes,
    activityReadPermission: activityReadStatus.permission,
    activityReadError: activityReadStatus.error,
    lastPollAt: config.lastPollAt ? config.lastPollAt.toISOString() : null,
    lastPollError: config.lastPollError,
    lastPostAt: stats[0]?.lastPostAt
      ? new Date(stats[0].lastPostAt).toISOString()
      : null,
    totalPosted: stats[0]?.total ?? 0,
  });
});

router.post("/poll-now", async (req, res) => {
  try {
    const rawDays = req.body?.lookbackDays;
    const days =
      typeof rawDays === "number" && Number.isFinite(rawDays)
        ? Math.min(30, Math.max(1, rawDays))
        : undefined;
    const result = await pollClubActivities({
      manual: true,
      ...(days !== undefined
        ? { lookbackMs: days * 24 * 60 * 60 * 1000 }
        : {}),
    });
    res.json(result);
  } catch (err) {
    res
      .status(400)
      .json({ error: err instanceof Error ? err.message : String(err) });
  }
});

export default router;
