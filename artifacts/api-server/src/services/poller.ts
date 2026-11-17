import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import {
  db,
  botConfigTable,
  postedRunsTable,
  syncStateTable,
} from "@workspace/db";
import { assertSyncActive, withSyncLock } from "../lib/syncExecution";
import { checkStravaCooldown, StravaRateLimitError } from "../lib/stravaRateLimit";
import { logger } from "../lib/logger";
import {
  getStravaToken,
  listOwnActivities,
  getAthleteProfile,
  isActivityReadPermissionError,
  NO_INDIVIDUAL_AUTHORIZATION_ERROR,
  requireAvailableStravaTokens,
  type ClubActivity,
} from "../lib/strava";
import { listAthletesWithTokens, toShortName } from "../lib/stravaAthletes";
import { getSlackToken, postSlackMessage, SlackDeliveryUncertainError } from "../lib/slack";
import { buildSlackMessage } from "./format";
import { getBotConfig } from "./config";

/** Wait this long before posting, so runners can rename the default title. */
const POST_DELAY_MS = 30 * 60 * 1000;
/** Only consider an athlete's own activities from this recent window. */
const DIRECT_WINDOW_MS = 48 * 60 * 60 * 1000;
const ACTIVITY_READ_PERMISSION_ERROR =
  "Strava activity:read permission is missing for one or more authorized athletes. Ask them to re-authorize through the Strava authorization link.";
const DIRECT_AUTHORIZATION_ERROR =
  "Could not read one or more individually authorized Strava accounts. Ask affected athletes to re-authorize with activity:read access.";

export type ActivityReadPermissionStatus = "granted" | "missing" | "unknown";

export interface ActivityReadStatus {
  permission: ActivityReadPermissionStatus;
  error: string | null;
}

let activityReadStatus: ActivityReadStatus = {
  permission: "unknown",
  error: null,
};

export function getActivityReadStatus(): ActivityReadStatus {
  return { ...activityReadStatus };
}

function setActivityReadStatus(status: ActivityReadStatus): void {
  activityReadStatus = { ...status };
}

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
  source: "poll" | "direct",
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
      startDate: activity.startDate ?? null,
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
      throw new Error("Slack connection or destination unavailable during delivery");
    }
    const { text, blocks } = buildSlackMessage(activity);
    try {
      await postSlackMessage(slackToken, config.slackChannelId, text, blocks);
    } catch (err) {
      if (err instanceof SlackDeliveryUncertainError) {
        logger.error({ activityId: activity.stravaActivityId }, "Slack delivery uncertain; retaining dedup record for operator review");
        throw err;
      }
      logger.error({ err }, "Failed to post to Slack; removing record so it retries");
      await rollback();
      throw err;
    }
  }
  return true;
}

/** Has this Strava activity ID already been posted (under any title)? */
async function alreadyPostedById(activityId: string): Promise<boolean> {
  const rows = await db
    .select({ id: postedRunsTable.id })
    .from(postedRunsTable)
    .where(eq(postedRunsTable.stravaActivityId, activityId))
    .limit(1);
  return rows.length > 0;
}

export interface PollOptions {
  /** Override the direct-feed lookback window (defaults to 48 hours). */
  lookbackMs?: number;
  /**
   * Manual (Force Sync) polls always post — they never silently backfill,
   * even on the first poll after boot with an empty table.
   */
  manual?: boolean;
}

export async function pollClubActivities(
  options: PollOptions = {},
): Promise<PollOutcome> {
  return withSyncLock(() => pollClubActivitiesLocked(options));
}

async function pollClubActivitiesLocked(options: PollOptions): Promise<PollOutcome> {
  assertSyncActive();
  await checkStravaCooldown();
  // Reset this at the beginning of every poll. A failed connection or a
  // token without a usable activity feed must not leave stale status behind.
  setActivityReadStatus({ permission: "unknown", error: null });
  const config = await getBotConfig();
  if (!config.slackChannelId) {
    throw new Error("No Slack channel configured");
  }
  const stravaToken = await getStravaToken();
  const slackToken = await getSlackToken();
  if (!slackToken) {
    throw new Error("Slack is not connected");
  }

  // On the very first poll after boot with an empty table, backfill silently:
  // record existing items without posting, so we only announce new runs.
  const [{ count }] = (await db
    .select({ count: sql<number>`count(*)::int` })
    .from(postedRunsTable)) as [{ count: number }];
  const silentBackfill = !options.manual && firstPollAfterBoot && count === 0;

  const now = Date.now();
  let posted = 0;
  let checked = 0;

  // ---------------------------------------------------------------------
  // Poll only athletes who have individually authorized the app (and the
  // server token owner). Their OWN activity feeds have real IDs, titles,
  // start times and route polylines. The retired club activity feed is not
  // queried, so a run can never arrive through both paths.
  // ---------------------------------------------------------------------
  let directPollComplete = true;
  let activityReadFailure: string | null = null;
  let athleteTokens: string[] = [];
  const knownProfiles = new Map<string, { id: string; name: string }>();
  try {
    athleteTokens = (await listAthletesWithTokens()).map((athlete) => {
      knownProfiles.set(athlete.token, { id: athlete.athleteId, name: athlete.name });
      return athlete.token;
    });
  } catch (err) {
    logger.warn({ err }, "Could not load authorized athletes");
    directPollComplete = false;
    activityReadFailure = DIRECT_AUTHORIZATION_ERROR;
  }
  let tokens: Set<string>;
  try {
    tokens = requireAvailableStravaTokens(stravaToken, athleteTokens);
  } catch (err) {
    setActivityReadStatus({
      permission: "unknown",
      error: NO_INDIVIDUAL_AUTHORIZATION_ERROR,
    });
    throw err;
  }

  type DirectCandidate = ClubActivity & { endMs: number; athleteId: string };
  const directCandidates: DirectCandidate[] = [];
  const completedAthletes = new Set<string>();
  const processedAthletes = new Set<string>();
  const pendingSince = new Map<string, number>();
  let missingActivityReadPermission = false;
  for (const token of tokens) {
    assertSyncActive();
    let shortName: string;
    let athleteId: string;
    try {
      const known = knownProfiles.get(token);
      const profile = known ?? await getAthleteProfile(token);
      athleteId = profile.id;
      if (processedAthletes.has(athleteId)) continue;
      processedAthletes.add(athleteId);
      shortName = toShortName("name" in profile ? profile.name
        : [profile.firstname, profile.lastname].filter(Boolean).join(" "));
    } catch (err) {
      assertSyncActive();
      if (err instanceof StravaRateLimitError) throw err;
      logger.warn({ err }, "Could not fetch an athlete's profile");
      directPollComplete = false;
      if (!activityReadFailure) {
        activityReadFailure = DIRECT_AUTHORIZATION_ERROR;
      }
      continue;
    }
    try {
      const [cursor] = await db.select().from(syncStateTable)
        .where(eq(syncStateTable.key, `athlete:${athleteId}`));
      // Keep an overlap for delayed uploads and runs still within the posting hold.
      // Bootstrap from last poll (or 48h); never truncate a known outage to 48h.
      const sinceMs = options.lookbackMs !== undefined
        ? now - options.lookbackMs
        : Math.min(now - DIRECT_WINDOW_MS,
          (cursor?.completedThrough ?? config.lastPollAt)?.getTime() ?? now - DIRECT_WINDOW_MS);
      if (!options.manual && !cursor) {
        await db.insert(syncStateTable).values({
          key: `athlete:${athleteId}`, completedThrough: new Date(sinceMs),
        }).onConflictDoNothing();
      }
      for (const o of await listOwnActivities(token, {
        sinceMs: sinceMs - 1000,
      })) {
        if (!o.startDate) continue;
        const startMs = o.startDate.getTime();
        if (startMs < sinceMs) continue;
        const candidate: DirectCandidate = {
          athleteId,
          stravaActivityId: String(o.id),
          athleteName: shortName,
          activityName: o.name || "Untitled activity",
          activityType: o.activityType,
          distanceMeters: o.distanceMeters,
          movingTimeSeconds: o.movingTimeSeconds,
          elapsedTimeSeconds: o.elapsedTimeSeconds,
          elevationGainMeters: o.elevationGainMeters,
          polyline: o.polyline,
          startDate: o.startDate,
          endMs: startMs + o.elapsedTimeSeconds * 1000,
        };
        if (
          config.runsOnly &&
          !candidate.activityType.toLowerCase().includes("run")
        ) {
          continue;
        }
        if (isErrantActivity(candidate)) continue;
        directCandidates.push(candidate);
      }
      completedAthletes.add(athleteId);
    } catch (err) {
      assertSyncActive();
      if (err instanceof StravaRateLimitError) throw err;
      directPollComplete = false;
      if (isActivityReadPermissionError(err)) {
        missingActivityReadPermission = true;
      } else if (!activityReadFailure) {
        activityReadFailure =
          "Could not read one or more authorized Strava activity feeds.";
      }
      logger.warn(
        { err },
        isActivityReadPermissionError(err)
          ? "An athlete's Strava token is missing the activity:read permission; ask the athlete to re-authorize"
          : "Could not list an athlete's own activities",
      );
    }
  }

  // Oldest first so Slack messages appear in chronological order.
  directCandidates.sort((a, b) => a.endMs - b.endMs);
  for (const candidate of directCandidates) {
    assertSyncActive();
    checked += 1;
    // Wait 30 minutes after the run finished before posting, so the
    // runner has a chance to replace the default Strava title.
    if (!silentBackfill && now - candidate.endMs < POST_DELAY_MS) {
      pendingSince.set(candidate.athleteId, Math.min(
        pendingSince.get(candidate.athleteId) ?? now,
        candidate.startDate!.getTime(),
      ));
      continue;
    }
    // A title edit changes the fingerprint — never re-post a run whose
    // Strava ID we have already announced under an earlier title.
    if (await alreadyPostedById(candidate.stravaActivityId!)) continue;
    const { endMs: _end, athleteId: _athleteId, ...activity } = candidate;
    try {
      const isNew = await postActivityIfNew(activity, "direct", {
        skipSlackPost: silentBackfill,
      });
      if (isNew && !silentBackfill) posted += 1;
    } catch (err) {
      completedAthletes.delete(candidate.athleteId);
      activityReadFailure = "One or more runs could not be delivered to Slack. Check server logs before retrying uncertain deliveries.";
      assertSyncActive();
      // One failed Slack post must not abort the rest of the sync.
      logger.warn(
        { err, activityId: candidate.stravaActivityId },
        "Failed to post a run; continuing with the rest",
      );
    }
  }

  // Manual narrow lookbacks must never erase an outstanding catch-up interval.
  if (!options.manual && options.lookbackMs === undefined) {
    for (const athleteId of completedAthletes) {
      const completedThrough = new Date(Math.min(
        now - DIRECT_WINDOW_MS, pendingSince.get(athleteId) ?? now,
      ));
      await db.insert(syncStateTable)
        .values({ key: `athlete:${athleteId}`, completedThrough })
        .onConflictDoUpdate({ target: syncStateTable.key,
          set: { completedThrough } });
    }
  }

  const permissionError = missingActivityReadPermission
    ? ACTIVITY_READ_PERMISSION_ERROR
    : activityReadFailure;
  setActivityReadStatus({
    permission: missingActivityReadPermission
      ? "missing"
      : activityReadFailure || !directPollComplete
        ? "unknown"
        : "granted",
    error: permissionError,
  });

  // Do not mark a failed first poll as complete. This keeps the existing
  // silent-backfill behavior: once access is restored, old activities are
  // recorded as history instead of being announced all at once.
  if (directPollComplete) firstPollAfterBoot = false;

  await db
    .update(botConfigTable)
    .set({ lastPollAt: new Date(now), lastPollError: permissionError })
    .where(eq(botConfigTable.id, 1));

  return { checked, posted };
}

let pollTimer: NodeJS.Timeout | null = null;

async function pollTick(): Promise<void> {
  try {
    const config = await getBotConfig();
    if (!config.pollingEnabled || !config.slackChannelId) {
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
  if (process.env.NODE_ENV === "production" && process.env.SCHEDULER_TOKEN) {
    logger.info("External scheduler enabled; in-process run timer disabled");
    return;
  }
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
  if (process.env.NODE_ENV === "production" && process.env.SCHEDULER_TOKEN) return;
  pollTimer = setTimeout(() => {
    void pollTick();
  }, 5 * 1000);
}
