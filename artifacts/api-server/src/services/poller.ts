import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, botConfigTable, postedRunsTable } from "@workspace/db";
import { logger } from "../lib/logger";
import {
  getStravaToken,
  getClubActivities,
  listOwnActivities,
  getActivityById,
  getAthleteProfile,
  type ClubActivity,
} from "../lib/strava";
import { listAthletesWithTokens } from "../lib/stravaAthletes";
import { getSlackToken, postSlackMessage } from "../lib/slack";
import { buildSlackMessage } from "./format";
import { getBotConfig } from "./config";

export function activityFingerprint(a: ClubActivity): string {
  const raw = [
    a.athleteName,
    a.activityName,
    a.distanceMeters.toFixed(1),
    String(a.movingTimeSeconds),
    String(a.elapsedTimeSeconds),
  ].join("|");
  return createHash("sha256").update(raw).digest("hex");
}

export interface PollOutcome {
  checked: number;
  posted: number;
}

/**
 * Errant/junk entries: shorter than 100 m, or a pace slower than
 * 10:00 /km (600 s/km). These are usually GPS glitches or accidental
 * recordings and should never be announced (or even recorded).
 */
export function isErrantActivity(a: ClubActivity): boolean {
  if (a.distanceMeters < 100) return true;
  if (a.movingTimeSeconds > 0) {
    const secPerKm = a.movingTimeSeconds / (a.distanceMeters / 1000);
    if (secPerKm > 600) return true;
  }
  return false;
}

let firstPollAfterBoot = true;

export async function postActivityIfNew(
  activity: ClubActivity,
  source: "poll" | "webhook",
  options: { skipSlackPost?: boolean } = {},
): Promise<boolean> {
  const fingerprint = activityFingerprint(activity);
  const inserted = await db
    .insert(postedRunsTable)
    .values({
      fingerprint,
      athleteName: activity.athleteName,
      activityName: activity.activityName,
      activityType: activity.activityType,
      distanceMeters: activity.distanceMeters,
      movingTimeSeconds: activity.movingTimeSeconds,
      elapsedTimeSeconds: activity.elapsedTimeSeconds,
      elevationGainMeters: activity.elevationGainMeters,
      source,
      stravaActivityId: activity.stravaActivityId ?? null,
      polyline: activity.polyline ?? null,
    })
    .onConflictDoNothing({ target: postedRunsTable.fingerprint })
    .returning({ id: postedRunsTable.id });

  if (inserted.length === 0) return false;

  if (!options.skipSlackPost) {
    const rollback = async () => {
      await db
        .delete(postedRunsTable)
        .where(eq(postedRunsTable.id, inserted[0]!.id));
    };
    const config = await getBotConfig();
    const slackToken = await getSlackToken();
    if (!slackToken || !config.slackChannelId) {
      // Cannot deliver — undo the record so a future poll retries.
      await rollback();
      return false;
    }
    const { text, blocks } = buildSlackMessage(activity);
    try {
      await postSlackMessage(slackToken, config.slackChannelId, text, blocks);
    } catch (err) {
      logger.error({ err }, "Failed to post to Slack; removing record so it retries");
      await rollback();
      throw err;
    }
  }
  return true;
}

export async function pollClubActivities(): Promise<PollOutcome> {
  const config = await getBotConfig();
  if (!config.stravaClubId) {
    throw new Error("No Strava club configured");
  }
  if (!config.slackChannelId) {
    throw new Error("No Slack channel configured");
  }
  const stravaToken = await getStravaToken();
  if (!stravaToken) {
    throw new Error("Strava is not connected");
  }
  const slackToken = await getSlackToken();
  if (!slackToken) {
    throw new Error("Slack is not connected");
  }

  const activities = await getClubActivities(stravaToken, config.stravaClubId);

  const filtered = (
    config.runsOnly
      ? activities.filter((a) => a.activityType.toLowerCase().includes("run"))
      : activities
  ).filter((a) => !isErrantActivity(a));

  // The club feed omits activity IDs, but each authorized athlete's own
  // recent activities include them. Match feed entries against them (by
  // name + distance + times) so those runs still get a Strava link + map.
  const enrichTokens = new Map<string, string>(); // activityId -> token to fetch details with
  const tokens = new Set<string>([stravaToken]);
  try {
    for (const athlete of await listAthletesWithTokens()) {
      tokens.add(athlete.token);
    }
  } catch (err) {
    logger.warn({ err }, "Could not load authorized athletes");
  }
  const byKey = new Map<string, { id: number; token: string }>();
  for (const token of tokens) {
    try {
      // The club feed shows athletes as "First L." — derive the same short
      // form for this token's owner so the match key includes athlete
      // identity and cannot cross runners with identical run stats.
      const profile = await getAthleteProfile(token);
      const shortName = [
        profile.firstname,
        profile.lastname ? `${profile.lastname[0]}.` : "",
      ]
        .filter(Boolean)
        .join(" ")
        .trim();
      for (const o of await listOwnActivities(token)) {
        byKey.set(
          `${shortName}|${o.name}|${o.distanceMeters.toFixed(1)}|${o.movingTimeSeconds}|${o.elapsedTimeSeconds}`,
          { id: o.id, token },
        );
      }
    } catch (err) {
      logger.warn({ err }, "Could not list an athlete's activities for enrichment");
    }
  }
  for (const a of filtered) {
    const key = `${a.athleteName}|${a.activityName}|${a.distanceMeters.toFixed(1)}|${a.movingTimeSeconds}|${a.elapsedTimeSeconds}`;
    const match = byKey.get(key);
    if (match) {
      a.stravaActivityId = String(match.id);
      enrichTokens.set(String(match.id), match.token);
    }
  }

  // On the very first poll after boot with an empty table, backfill silently:
  // record existing feed items without posting, so we only announce new runs.
  const [{ count }] = (await db
    .select({ count: sql<number>`count(*)::int` })
    .from(postedRunsTable)) as [{ count: number }];
  const silentBackfill = firstPollAfterBoot && count === 0;
  firstPollAfterBoot = false;

  let posted = 0;
  // Post oldest-first so Slack messages appear in chronological order.
  for (const activity of [...filtered].reverse()) {
    // Fetch the route polyline (needed for the map image) lazily — only
    // for activities that are actually new and have a matched ID.
    const token = activity.stravaActivityId
      ? enrichTokens.get(activity.stravaActivityId)
      : undefined;
    if (activity.stravaActivityId && token && !activity.polyline) {
      const idForLog = activity.stravaActivityId;
      const already = await db
        .select({ id: postedRunsTable.id })
        .from(postedRunsTable)
        .where(eq(postedRunsTable.fingerprint, activityFingerprint(activity)))
        .limit(1);
      if (already.length === 0) {
        try {
          const detail = await getActivityById(token, activity.stravaActivityId);
          activity.polyline = detail.polyline;
        } catch (err) {
          logger.warn({ err, activityId: idForLog }, "Polyline fetch failed");
        }
      }
    }
    const isNew = await postActivityIfNew(activity, "poll", {
      skipSlackPost: silentBackfill,
    });
    if (isNew && !silentBackfill) posted += 1;
  }

  await db
    .update(botConfigTable)
    .set({ lastPollAt: new Date(), lastPollError: null })
    .where(eq(botConfigTable.id, 1));

  return { checked: filtered.length, posted };
}

let pollTimer: NodeJS.Timeout | null = null;

async function pollTick(): Promise<void> {
  try {
    const config = await getBotConfig();
    if (
      !config.pollingEnabled ||
      !config.stravaClubId ||
      !config.slackChannelId
    ) {
      return;
    }
    const result = await pollClubActivities();
    if (result.posted > 0) {
      logger.info(result, "Poll posted new runs");
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn({ err }, "Poll failed");
    try {
      await db
        .update(botConfigTable)
        .set({ lastPollAt: new Date(), lastPollError: message })
        .where(eq(botConfigTable.id, 1));
    } catch {
      // ignore secondary failure
    }
  } finally {
    await scheduleNext();
  }
}

async function scheduleNext(): Promise<void> {
  let minutes = 5;
  try {
    const config = await getBotConfig();
    minutes = Math.min(60, Math.max(2, config.pollIntervalMinutes));
  } catch {
    // use default
  }
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = setTimeout(() => {
    void pollTick();
  }, minutes * 60 * 1000);
}

export function startPoller(): void {
  // First tick shortly after boot, then on the configured interval.
  pollTimer = setTimeout(() => {
    void pollTick();
  }, 15 * 1000);
  logger.info("Strava club poller scheduled");
}

/**
 * Apply config changes (interval / enabled) immediately instead of waiting
 * for the currently scheduled timer to fire. Runs a tick soon; pollTick
 * itself re-checks pollingEnabled and reschedules with the fresh interval.
 */
export function reschedulePoller(): void {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = setTimeout(() => {
    void pollTick();
  }, 5 * 1000);
}
