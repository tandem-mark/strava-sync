import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { db, postedRunsTable } from "@workspace/db";
import { logger } from "../lib/logger";
import { getStravaToken, getActivityById } from "../lib/strava";
import { renderRoutePng } from "../services/mapImage";

const router: IRouter = Router();

// Small in-memory cache so Slack's (repeated) image fetches don't hammer Strava.
const cache = new Map<string, { png: Buffer; at: number }>();
const CACHE_TTL_MS = 60 * 60 * 1000;
const CACHE_MAX = 100;

// Public endpoint — cap how many uncached renders (Strava fetch + sharp)
// can be triggered per minute, mirroring the webhook route's approach.
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_RENDERS = 30;
let windowStart = Date.now();
let windowCount = 0;

function rateLimited(): boolean {
  const now = Date.now();
  if (now - windowStart > RATE_WINDOW_MS) {
    windowStart = now;
    windowCount = 0;
  }
  windowCount += 1;
  return windowCount > RATE_MAX_RENDERS;
}

router.get("/map/:activityId.png", async (req, res) => {
  const activityId = String(req.params.activityId ?? "");
  if (!/^\d{1,20}$/.test(activityId)) {
    res.status(400).json({ error: "Invalid activity id" });
    return;
  }
  try {
    const cached = cache.get(activityId);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
      res.setHeader("Content-Type", "image/png");
      res.setHeader("Cache-Control", "public, max-age=86400");
      res.send(cached.png);
      return;
    }

    // Only serve maps for activities this bot actually posted — never
    // arbitrary Strava activities reachable with the server's credentials.
    const known = await db
      .select({ id: postedRunsTable.id, polyline: postedRunsTable.polyline })
      .from(postedRunsTable)
      .where(eq(postedRunsTable.stravaActivityId, activityId))
      .limit(1);
    if (known.length === 0) {
      res.status(404).json({ error: "Unknown activity" });
      return;
    }

    if (rateLimited()) {
      res.status(429).json({ error: "Too many requests" });
      return;
    }

    // Prefer the route stored at post time (works regardless of which
    // athlete's token was used); fall back to a Strava fetch for old rows.
    let polyline = known[0]!.polyline;
    if (!polyline) {
      const token = await getStravaToken();
      if (!token) {
        res.status(503).json({ error: "Strava is not connected" });
        return;
      }
      polyline = (await getActivityById(token, activityId)).polyline;
    }
    if (!polyline) {
      res.status(404).json({ error: "Activity has no route" });
      return;
    }
    const png = await renderRoutePng(polyline);

    cache.set(activityId, { png, at: Date.now() });
    if (cache.size > CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }

    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.send(png);
  } catch (err) {
    logger.warn({ err, activityId }, "Map image render failed");
    res.status(404).json({ error: "Map unavailable" });
  }
});

export default router;
