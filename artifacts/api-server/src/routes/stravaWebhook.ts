import { Router, type IRouter } from "express";
import { logger } from "../lib/logger";
import { randomBytes } from "node:crypto";
import { getStravaToken, getActivityById, getAthleteProfile } from "../lib/strava";
import {
  getAthleteToken,
  getAthleteShortName,
  toShortName,
} from "../lib/stravaAthletes";
import { getBotConfig } from "../services/config";
import { postActivityIfNew, isErrantActivity } from "../services/poller";

// Cached Strava athlete ID of the server's own token, so webhook events can
// be restricted to known athletes (authorized clubmates or the token owner).
let envOwnerId: string | null | undefined;
async function getEnvOwnerId(token: string): Promise<string | null> {
  if (envOwnerId !== undefined) return envOwnerId;
  try {
    envOwnerId = (await getAthleteProfile(token)).id;
  } catch {
    envOwnerId = null;
  }
  return envOwnerId;
}

const router: IRouter = Router();

// Random per boot: the webhook subscription self-registers at startup with
// this same value, so it never needs to be a stored (committable) secret.
export const STRAVA_VERIFY_TOKEN =
  process.env.STRAVA_WEBHOOK_VERIFY_TOKEN ??
  randomBytes(16).toString("hex");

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
    owner_id?: unknown;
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
    // Only process events for known athletes: clubmates who authorized the
    // app (their own token is used) or the server token's owner. Anything
    // else is ignored — never fetch arbitrary activities for forged events.
    if (typeof event.owner_id !== "number") return;
    const ownerId = String(event.owner_id);
    let token = await getAthleteToken(ownerId);
    if (!token) {
      const serverToken = await getStravaToken();
      if (serverToken && (await getEnvOwnerId(serverToken)) === ownerId) {
        token = serverToken;
      }
    }
    if (!token || !event.object_id) return;
    const activity = await getActivityById(token, String(event.object_id));

    // The by-ID activity fetch does NOT include the athlete's name, so
    // resolve it from our records in the club feed's "First L." format.
    // This must match the poll path exactly — the dedup fingerprint
    // includes the name, and a mismatch causes double-posting.
    let athleteName = await getAthleteShortName(ownerId);
    if (!athleteName) {
      try {
        const profile = await getAthleteProfile(token);
        athleteName = toShortName(
          [profile.firstname, profile.lastname].filter(Boolean).join(" "),
        );
      } catch {
        athleteName = null;
      }
    }
    if (!athleteName) {
      logger.warn({ ownerId }, "Skipping webhook event: no athlete name");
      return;
    }
    const config = await getBotConfig();
    if (
      config.runsOnly &&
      !activity.activityType.toLowerCase().includes("run")
    ) {
      return;
    }
    const candidate = {
      stravaActivityId: String(activity.id),
      athleteName,
      activityName: activity.activityName,
      activityType: activity.activityType,
      distanceMeters: activity.distanceMeters,
      movingTimeSeconds: activity.movingTimeSeconds,
      elapsedTimeSeconds: activity.elapsedTimeSeconds,
      elevationGainMeters: activity.elevationGainMeters,
      polyline: activity.polyline,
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
