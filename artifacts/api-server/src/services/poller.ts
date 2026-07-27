import { createHash } from "node:crypto";
import { eq, lt, sql } from "drizzle-orm";
import {
  db,
  botConfigTable,
  postedRunsTable,
  seenActivitiesTable,
} from "@workspace/db";
import { logger } from "../lib/logger";
import {
  getStravaToken,
  getClubActivities,
  listOwnActivities,
  getAthleteProfile,
  type ClubActivity,
} from "../lib/strava";
import {
  listAthletesWithTokens,
  listAuthorizedAthleteNameKeys,
  athleteNameKey,
  athleteNameKeyVariants,
  toShortName,
} from "../lib/stravaAthletes";
import { getSlackToken, postSlackMessage } from "../lib/slack";
import { buildSlackMessage } from "./format";
import { getBotConfig } from "./config";

/** Wait this long before posting, so runners can rename the default title. */
const POST_DELAY_MS = 30 * 60 * 1000;
/** Only consider an athlete's own activities from this recent window. */
const DIRECT_WINDOW_MS = 48 * 60 * 60 * 1000;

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
  const directWindowMs = options.lookbackMs ?? DIRECT_WINDOW_MS;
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
  // Phase 1 — athletes with OAuth credentials (and the server token owner):
  // post from their OWN activity feed, which has real IDs, titles, start
  // times and route polylines. Their club-feed entries are skipped entirely
  // (phase 2), so a run can never arrive through both paths.
  // ---------------------------------------------------------------------
  // Names of everyone whose runs must NEVER come from the club feed.
  // Built from the strava_athletes table directly (not from live API
  // calls), so a broken token or failed profile fetch can't reopen the
  // club-feed path for an authorized athlete. If this list cannot be
  // built completely, the club feed is skipped for the whole poll.
  let excludedNameKeys: Set<string>;
  let exclusionComplete = true;
  try {
    excludedNameKeys = await listAuthorizedAthleteNameKeys();
  } catch (err) {
    logger.warn({ err }, "Could not load authorized athlete names");
    excludedNameKeys = new Set();
    exclusionComplete = false;
  }

  const tokens = new Set<string>([stravaToken]);
  try {
    for (const athlete of await listAthletesWithTokens()) {
      tokens.add(athlete.token);
    }
  } catch (err) {
    logger.warn({ err }, "Could not load authorized athletes");
  }

  const directShortNames = new Set<string>();
  type DirectCandidate = ClubActivity & { endMs: number };
  const directCandidates: DirectCandidate[] = [];
  for (const token of tokens) {
    // Profile fetch failure and activity-list failure must be handled
    // separately: only a failed profile fetch for the SERVER token leaves
    // the exclusion list incomplete (its owner isn't in strava_athletes).
    // A missing activity:read scope fails only the activity listing.
    let shortName: string;
    try {
      const profile = await getAthleteProfile(token);
      shortName = toShortName(
        [profile.firstname, profile.lastname].filter(Boolean).join(" "),
      );
      directShortNames.add(shortName);
      const fullName = [profile.firstname, profile.lastname]
        .filter(Boolean)
        .join(" ");
      for (const key of athleteNameKeyVariants(fullName)) {
        excludedNameKeys.add(key);
      }
      excludedNameKeys.add(athleteNameKey(shortName));
    } catch (err) {
      logger.warn({ err }, "Could not fetch an athlete's profile");
      if (token === stravaToken) exclusionComplete = false;
      continue;
    }
    try {
      for (const o of await listOwnActivities(token, {
        sinceMs: now - directWindowMs,
      })) {
        if (!o.startDate) continue;
        const startMs = o.startDate.getTime();
        if (startMs < now - directWindowMs) continue;
        const candidate: DirectCandidate = {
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
    } catch (err) {
      logger.warn(
        { err },
        "Could not list an athlete's own activities (token may lack the activity:read scope — ask the athlete to re-authorize)",
      );
    }
  }

  // Oldest first so Slack messages appear in chronological order.
  directCandidates.sort((a, b) => a.endMs - b.endMs);
  for (const candidate of directCandidates) {
    checked += 1;
    // Wait 30 minutes after the run finished before posting, so the
    // runner has a chance to replace the default Strava title.
    if (!silentBackfill && now - candidate.endMs < POST_DELAY_MS) continue;
    // A title edit changes the fingerprint — never re-post a run whose
    // Strava ID we have already announced under an earlier title.
    if (await alreadyPostedById(candidate.stravaActivityId!)) continue;
    const { endMs: _end, ...activity } = candidate;
    try {
      const isNew = await postActivityIfNew(activity, "direct", {
        skipSlackPost: silentBackfill,
      });
      if (isNew && !silentBackfill) posted += 1;
    } catch (err) {
      // One failed Slack post must not abort the rest of the sync.
      logger.warn(
        { err, activityId: candidate.stravaActivityId },
        "Failed to post a run; continuing with the rest",
      );
    }
  }

  // ---------------------------------------------------------------------
  // Phase 2 — the club feed, for everyone WITHOUT OAuth credentials.
  // The feed has no timestamps, so the 30-minute wait is enforced by
  // recording when each activity was first seen.
  // ---------------------------------------------------------------------
  if (!exclusionComplete) {
    // Never risk a duplicate: if we don't know the full set of authorized
    // athlete names, don't post anything from the club feed this round.
    logger.warn(
      "Skipping club feed this poll: authorized-athlete exclusion list is incomplete",
    );
    await db
      .update(botConfigTable)
      .set({ lastPollAt: new Date(), lastPollError: null })
      .where(eq(botConfigTable.id, 1));
    // Keep firstPollAfterBoot true so a cold-start silent backfill can
    // still cover the club feed on the next successful poll.
    return { checked, posted };
  }
  firstPollAfterBoot = false;
  const activities = await getClubActivities(stravaToken, config.stravaClubId);
  const filtered = (
    config.runsOnly
      ? activities.filter((a) => a.activityType.toLowerCase().includes("run"))
      : activities
  )
    .filter((a) => !isErrantActivity(a))
    // Runs by anyone in strava_athletes (or any live-token owner) are
    // delivered by phase 1 only — never from the club feed. Compared by
    // normalized name key, since the feed has no athlete IDs.
    .filter((a) => !excludedNameKeys.has(athleteNameKey(a.athleteName)));

  for (const activity of [...filtered].reverse()) {
    checked += 1;
    const fingerprint = activityFingerprint(activity);
    if (silentBackfill) {
      await postActivityIfNew(activity, "poll", { skipSlackPost: true });
      continue;
    }
    const [seen] = await db
      .insert(seenActivitiesTable)
      .values({ fingerprint })
      .onConflictDoNothing({ target: seenActivitiesTable.fingerprint })
      .returning({ firstSeenAt: seenActivitiesTable.firstSeenAt });
    let firstSeenAt = seen?.firstSeenAt;
    if (!firstSeenAt) {
      const [row] = await db
        .select({ firstSeenAt: seenActivitiesTable.firstSeenAt })
        .from(seenActivitiesTable)
        .where(eq(seenActivitiesTable.fingerprint, fingerprint))
        .limit(1);
      firstSeenAt = row?.firstSeenAt;
    }
    if (!firstSeenAt || now - firstSeenAt.getTime() < POST_DELAY_MS) continue;
    try {
      const isNew = await postActivityIfNew(activity, "poll");
      if (isNew) posted += 1;
    } catch (err) {
      logger.warn(
        { err, athleteName: activity.athleteName },
        "Failed to post a club-feed run; continuing with the rest",
      );
    }
  }

  // Drop stale first-seen records (title edits orphan the old fingerprint).
  await db
    .delete(seenActivitiesTable)
    .where(
      lt(seenActivitiesTable.firstSeenAt, new Date(now - 7 * 24 * 60 * 60 * 1000)),
    );

  await db
    .update(botConfigTable)
    .set({ lastPollAt: new Date(), lastPollError: null })
    .where(eq(botConfigTable.id, 1));

  return { checked, posted };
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
