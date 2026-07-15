import { Router, type IRouter } from "express";
import { logger } from "../lib/logger";
import { getStravaToken, getActivityById } from "../lib/strava";
import { getBotConfig } from "../services/config";
import { postActivityIfNew, isErrantActivity } from "../services/poller";

const router: IRouter = Router();

export const STRAVA_VERIFY_TOKEN =
  process.env.STRAVA_WEBHOOK_VERIFY_TOKEN ?? "club-runs-verify";

// Strava webhook subscription validation handshake
router.get("/strava/webhook", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];
  if (mode === "subscribe" && token === STRAVA_VERIFY_TOKEN && challenge) {
    res.json({ "hub.challenge": challenge });
    return;
  }
  res.status(403).json({ error: "Verification failed" });
});

// Simple in-memory rate limiter: the endpoint is public, so cap how much
// work forged events can trigger.
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_EVENTS = 30;
let windowStart = Date.now();
let windowCount = 0;

function rateLimited(): boolean {
  const now = Date.now();
  if (now - windowStart > RATE_WINDOW_MS) {
    windowStart = now;
    windowCount = 0;
  }
  windowCount += 1;
  return windowCount > RATE_MAX_EVENTS;
}

// Strava event receiver (best effort — only works for athletes who
// individually authorized the app; polling remains the baseline).
router.post("/strava/webhook", async (req, res) => {
  // Always ack fast — Strava requires a 200 within 2 seconds.
  res.status(200).json({ received: true });

  if (rateLimited()) return;

  const event = req.body as {
    object_type?: unknown;
    aspect_type?: unknown;
    object_id?: unknown;
  };
  // Strict shape validation — reject anything that doesn't look like a
  // genuine Strava activity-create event.
  if (
    event.object_type !== "activity" ||
    event.aspect_type !== "create" ||
    typeof event.object_id !== "number" ||
    !Number.isInteger(event.object_id) ||
    event.object_id <= 0
  ) {
    return;
  }
  try {
    const token = await getStravaToken();
    if (!token || !event.object_id) return;
    const activity = await getActivityById(token, String(event.object_id));
    const config = await getBotConfig();
    if (
      config.runsOnly &&
      !activity.activityType.toLowerCase().includes("run")
    ) {
      return;
    }
    const candidate = {
      stravaActivityId: String(activity.id),
      athleteName: activity.athleteName,
      activityName: activity.activityName,
      activityType: activity.activityType,
      distanceMeters: activity.distanceMeters,
      movingTimeSeconds: activity.movingTimeSeconds,
      elapsedTimeSeconds: activity.elapsedTimeSeconds,
      elevationGainMeters: activity.elevationGainMeters,
    };
    if (isErrantActivity(candidate)) return;
    const posted = await postActivityIfNew(candidate, "webhook");
    if (posted) {
      logger.info({ activityId: event.object_id }, "Webhook posted activity");
    }
  } catch (err) {
    logger.warn({ err }, "Webhook event processing failed");
  }
});

export default router;
