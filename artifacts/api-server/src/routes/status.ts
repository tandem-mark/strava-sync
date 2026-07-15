import { Router, type IRouter } from "express";
import { sql } from "drizzle-orm";
import { db, postedRunsTable } from "@workspace/db";
import { getBotConfig } from "../services/config";
import { getStravaToken } from "../lib/strava";
import { getSlackToken } from "../lib/slack";
import { pollClubActivities } from "../services/poller";

const router: IRouter = Router();

router.get("/status", async (_req, res) => {
  const [config, stravaToken, slackToken, stats] = await Promise.all([
    getBotConfig(),
    getStravaToken(),
    getSlackToken(),
    db
      .select({
        total: sql<number>`count(*)::int`,
        lastPostAt: sql<string | null>`max(${postedRunsTable.postedAt})`,
      })
      .from(postedRunsTable),
  ]);
  res.json({
    stravaConnected: !!stravaToken,
    slackConnected: !!slackToken,
    configured: !!(config.stravaClubId && config.slackChannelId),
    lastPollAt: config.lastPollAt ? config.lastPollAt.toISOString() : null,
    lastPollError: config.lastPollError,
    lastPostAt: stats[0]?.lastPostAt
      ? new Date(stats[0].lastPostAt).toISOString()
      : null,
    totalPosted: stats[0]?.total ?? 0,
  });
});

router.post("/poll-now", async (_req, res) => {
  try {
    const result = await pollClubActivities();
    res.json(result);
  } catch (err) {
    res
      .status(400)
      .json({ error: err instanceof Error ? err.message : String(err) });
  }
});

export default router;
