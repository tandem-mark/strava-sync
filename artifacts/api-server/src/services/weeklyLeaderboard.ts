import { and, eq } from "drizzle-orm";
import {
  db,
  weeklyLeaderboardClaimsTable,
  type WeeklyLeaderboardClaimRow,
} from "@workspace/db";
import { logger } from "../lib/logger";
import {
  getAthleteProfile,
  getStravaToken,
  isActivityReadPermissionError,
  listOwnActivities,
  NO_INDIVIDUAL_AUTHORIZATION_ERROR,
  type OwnActivity,
} from "../lib/strava";
import {
  listAthletesWithTokenStatus,
  toShortName,
  type AthleteTokenFailure,
  type AthleteWithToken,
} from "../lib/stravaAthletes";
import { getSlackToken, postSlackMessage } from "../lib/slack";
import { getBotConfig } from "./config";
import { assertSyncActive, withSyncLock } from "../lib/syncExecution";
import { StravaRateLimitError } from "../lib/stravaRateLimit";

export const WEEKLY_LEADERBOARD_TIME_ZONE = "Europe/Berlin";
export const WEEKLY_LEADERBOARD_HOUR = 9;
export const WEEKLY_LEADERBOARD_LIMIT = 10;
const WEEKLY_LEADERBOARD_MEDALS = ["🥇", "🥈", "🥉"] as const;
const WEEKLY_LEADERBOARD_MEDAL_EMOJI = [
  "first_place_medal",
  "second_place_medal",
  "third_place_medal",
] as const;
const WEEKLY_RETRY_MS = 5 * 60 * 1000;

const berlinDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: WEEKLY_LEADERBOARD_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function zonedParts(date: Date): ZonedParts {
  const values: Record<string, string> = {};
  for (const part of berlinDateFormatter.formatToParts(date)) {
    if (part.type !== "literal") values[part.type] = part.value;
  }
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    hour: Number(values.hour),
    minute: Number(values.minute),
    second: Number(values.second),
  };
}

function dateKey(parts: Pick<ZonedParts, "year" | "month" | "day">): string {
  return `${String(parts.year).padStart(4, "0")}-${String(parts.month).padStart(
    2,
    "0",
  )}-${String(parts.day).padStart(2, "0")}`;
}

function parseDateKey(key: string): { year: number; month: number; day: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) throw new Error(`Invalid local date key: ${key}`);
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  };
}

/** Add calendar days to a local Berlin date, not 24-hour UTC periods. */
export function addLocalDays(date: string, days: number): string {
  const parts = parseDateKey(date);
  const shifted = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return dateKey({
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  });
}

function timeZoneOffsetMs(instant: Date): number {
  const parts = zonedParts(instant);
  const asUtcWallClock = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  return asUtcWallClock - instant.getTime();
}

/**
 * Convert a Berlin wall-clock time to an instant. The second offset lookup is
 * what makes this correct across the CET/CEST transitions.
 */
export function berlinWallTimeToUtc(
  localDate: string,
  hour: number,
  minute = 0,
): Date {
  const parts = parseDateKey(localDate);
  const wallClockMs = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    hour,
    minute,
  );
  const firstGuess = new Date(wallClockMs - timeZoneOffsetMs(new Date(wallClockMs)));
  const corrected = wallClockMs - timeZoneOffsetMs(firstGuess);
  return new Date(corrected);
}

function mondayDateForLocalDate(localDate: string): string {
  const parts = parseDateKey(localDate);
  const day = new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();
  const daysSinceMonday = (day + 6) % 7;
  return addLocalDays(localDate, -daysSinceMonday);
}

export interface WeeklyAnchor {
  /** The Berlin local date of the Monday 09:00 boundary. */
  weekKey: string;
  /** The instant at which this leaderboard window ends. */
  end: Date;
}

function anchorForMonday(mondayDate: string): WeeklyAnchor {
  return {
    weekKey: mondayDate,
    end: berlinWallTimeToUtc(mondayDate, WEEKLY_LEADERBOARD_HOUR),
  };
}

/**
 * Return the current week's Monday boundary once it has arrived. Before
 * Monday 09:00 there is deliberately no due leaderboard; this preserves the
 * Monday schedule rather than treating an older boundary as newly due.
 */
export function getCurrentMondayAnchor(now: Date): WeeklyAnchor | null {
  const localMonday = mondayDateForLocalDate(dateKey(zonedParts(now)));
  const anchor = anchorForMonday(localMonday);
  return now.getTime() >= anchor.end.getTime() ? anchor : null;
}

export function getNextMondayAnchor(now: Date): WeeklyAnchor {
  const localMonday = mondayDateForLocalDate(dateKey(zonedParts(now)));
  const current = anchorForMonday(localMonday);
  return now.getTime() < current.end.getTime()
    ? current
    : anchorForMonday(addLocalDays(localMonday, 7));
}

export interface WeeklyWindow {
  weekKey: string;
  start: Date;
  end: Date;
}

/** The seven local Berlin days immediately preceding a Monday 09:00 boundary. */
export function getWeeklyWindowForAnchor(anchor: WeeklyAnchor): WeeklyWindow {
  return {
    weekKey: anchor.weekKey,
    start: berlinWallTimeToUtc(addLocalDays(anchor.weekKey, -7), WEEKLY_LEADERBOARD_HOUR),
    end: anchor.end,
  };
}

export function getCurrentWeeklyWindow(now: Date): WeeklyWindow | null {
  const anchor = getCurrentMondayAnchor(now);
  return anchor ? getWeeklyWindowForAnchor(anchor) : null;
}

export interface WeeklyActivity {
  stravaActivityId: string;
  athleteId: string;
  athleteName: string;
  activityType: string;
  distanceMeters: number;
  startDate: Date;
}

export interface WeeklyRunner {
  athleteId: string;
  athleteName: string;
  distanceKm: number;
  activityCount: number;
}

function isRunType(activityType: string): boolean {
  return activityType.toLowerCase().includes("run");
}

/**
 * Filter and aggregate by stable athlete/activity IDs. This function does not
 * use posted history: an activity that was posted late or not posted at all
 * still contributes when its start date falls in the local window.
 */
export function rankWeeklyActivities(
  activities: readonly WeeklyActivity[],
  limit = WEEKLY_LEADERBOARD_LIMIT,
): WeeklyRunner[] {
  const seenActivityIds = new Set<string>();
  const byAthlete = new Map<
    string,
    { athleteName: string; distanceMeters: number; activityCount: number }
  >();

  for (const activity of activities) {
    if (
      !activity.stravaActivityId ||
      seenActivityIds.has(activity.stravaActivityId) ||
      !isRunType(activity.activityType) ||
      !Number.isFinite(activity.distanceMeters) ||
      activity.distanceMeters < 0 ||
      !Number.isFinite(activity.startDate.getTime())
    ) {
      continue;
    }
    seenActivityIds.add(activity.stravaActivityId);
    const current = byAthlete.get(activity.athleteId) ?? {
      athleteName: activity.athleteName,
      distanceMeters: 0,
      activityCount: 0,
    };
    current.distanceMeters += activity.distanceMeters;
    current.activityCount += 1;
    byAthlete.set(activity.athleteId, current);
  }

  return [...byAthlete.entries()]
    .map(([athleteId, value]) => ({
      athleteId,
      athleteName: value.athleteName,
      distanceKm: value.distanceMeters / 1000,
      activityCount: value.activityCount,
    }))
    .sort((a, b) => {
      const distanceOrder = b.distanceKm - a.distanceKm;
      if (distanceOrder !== 0) return distanceOrder;
      const nameOrder = a.athleteName.localeCompare(b.athleteName, "en", {
        sensitivity: "base",
      });
      return nameOrder !== 0 ? nameOrder : a.athleteId.localeCompare(b.athleteId);
    })
    .slice(0, limit);
}

export interface WeeklyLeaderboardMessage {
  text: string;
  blocks: unknown[];
}

function escapeSlackText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function formatRunnerStats(runner: WeeklyRunner): string {
  const runLabel = runner.activityCount === 1 ? "run" : "runs";
  return ` — ${runner.distanceKm.toFixed(2)} km (${runner.activityCount} ${runLabel})`;
}

function formatRunnerLine(runner: WeeklyRunner, index: number): string {
  const medal = WEEKLY_LEADERBOARD_MEDALS[index];
  const name = escapeSlackText(runner.athleteName);
  const decoratedName = medal ? `${name} ${medal}` : name;
  return `${index + 1}. ${decoratedName}${formatRunnerStats(runner)}`;
}

function buildRunnerListItem(runner: WeeklyRunner, index: number): unknown {
  const medal = WEEKLY_LEADERBOARD_MEDAL_EMOJI[index];
  const elements: unknown[] = [{ type: "text", text: runner.athleteName }];
  if (medal) {
    elements.push({ type: "text", text: " " }, { type: "emoji", name: medal });
  }
  elements.push({ type: "text", text: formatRunnerStats(runner) });
  return { type: "rich_text_section", elements };
}

function buildRunnerListsBlock(runners: readonly WeeklyRunner[]): unknown {
  const top = runners.slice(0, 3);
  const rest = runners.slice(3);
  const lists: unknown[] = [
    {
      type: "rich_text_list",
      style: "ordered",
      elements: top.map((runner, index) => buildRunnerListItem(runner, index)),
    },
  ];
  if (rest.length > 0) {
    lists.push({
      type: "rich_text_list",
      style: "ordered",
      offset: 3,
      elements: rest.map((runner, index) =>
        buildRunnerListItem(runner, index + 3),
      ),
    });
  }
  return { type: "rich_text", elements: lists };
}

function formatWindow(window: WeeklyWindow): string {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: WEEKLY_LEADERBOARD_TIME_ZONE,
    dateStyle: "medium",
    timeStyle: "short",
  });
  return `${formatter.format(window.start)}–${formatter.format(window.end)} ${WEEKLY_LEADERBOARD_TIME_ZONE}`;
}

export function buildWeeklyLeaderboardMessage(
  runners: readonly WeeklyRunner[],
  window: WeeklyWindow,
  failures: readonly AthleteTokenFailure[] = [],
): WeeklyLeaderboardMessage {
  const period = formatWindow(window);
  const lines =
    runners.length > 0
      ? runners.map((runner, index) => formatRunnerLine(runner, index))
      : ["No runs were recorded in this window."];
  const failureLines = failures.map(
    (failure) =>
      `${escapeSlackText(toShortName(failure.name))}: ${escapeSlackText(failure.reason)}`,
  );
  const warning =
    failureLines.length > 0
      ? `\n\n:warning: Activity data was unavailable for some authorized runners. Re-authorize affected Strava accounts with activity:read access:\n${failureLines.map((line) => `• ${line}`).join("\n")}`
      : "";
  const text = `:trophy: *Weekly running leaderboard*\n_Window: ${period}_\n${lines.join("\n")}${warning}`;

  const blocks: unknown[] = [
    {
      type: "header",
      text: { type: "plain_text", text: "Weekly running leaderboard" },
    },
    {
      type: "context",
      elements: [{ type: "mrkdwn", text: `*Window:* ${period}` }],
    },
  ];
  if (runners.length > 0) {
    blocks.push(buildRunnerListsBlock(runners));
  } else {
    blocks.push({
      type: "section",
      text: { type: "mrkdwn", text: lines[0] },
    });
  }
  if (warning) {
    blocks.push({
      type: "section",
      text: { type: "mrkdwn", text: warning.trim() },
    });
  }
  return { text, blocks };
}

export interface WeeklyCollection {
  runners: WeeklyRunner[];
  failures: AthleteTokenFailure[];
}

function asWeeklyActivity(
  athlete: AthleteWithToken,
  activity: OwnActivity,
): WeeklyActivity | null {
  if (!activity.startDate || !Number.isFinite(activity.startDate.getTime())) return null;
  return {
    stravaActivityId: String(activity.id),
    athleteId: athlete.athleteId,
    athleteName: toShortName(athlete.name),
    activityType: activity.activityType,
    distanceMeters: activity.distanceMeters,
    startDate: activity.startDate,
  };
}

function athleteProfileName(firstname: string, lastname: string): string {
  return [firstname, lastname].filter(Boolean).join(" ").trim() || "Unknown athlete";
}

export async function collectWeeklyActivities(
  window: WeeklyWindow,
): Promise<WeeklyCollection> {
  const tokenStatus = await listAthletesWithTokenStatus();
  const failures = [...tokenStatus.failures];
  const athletes = [...tokenStatus.athletes];

  // The server/secret token is the owner's own activity feed. It is not a
  // club fallback: profile lookup identifies exactly one authorized owner,
  // which is merged by athlete ID below.
  let serverToken: string | null = null;
  try {
    serverToken = await getStravaToken();
  } catch (error) {
    assertSyncActive();
    if (error instanceof StravaRateLimitError) throw error;
    failures.push({
      athleteId: "server-owner",
      name: "Server Strava owner",
      reason: "server authorization could not be read",
    });
    logger.warn({ err: error }, "Could not resolve the server Strava token");
  }
  if (serverToken) {
    try {
      const profile = await getAthleteProfile(serverToken);
      if (!athletes.some((athlete) => athlete.athleteId === profile.id)) {
        athletes.push({
          athleteId: profile.id,
          name: athleteProfileName(profile.firstname, profile.lastname),
          token: serverToken,
        });
      }
    } catch (error) {
      assertSyncActive();
      if (error instanceof StravaRateLimitError) throw error;
      failures.push({
        athleteId: "server-owner",
        name: "Server Strava owner",
        reason: isActivityReadPermissionError(error)
          ? "activity:read permission is missing"
          : "server activity authorization could not be read",
      });
      logger.warn({ err: error }, "Could not identify the server Strava owner");
    }
  }

  if (athletes.length === 0) {
    const detail =
      failures.length > 0
        ? ` ${failures.map((failure) => `${failure.name}: ${failure.reason}`).join("; ")}`
        : "";
    throw new Error(`${NO_INDIVIDUAL_AUTHORIZATION_ERROR}${detail}`);
  }

  const activities: WeeklyActivity[] = [];
  let successfulFeeds = 0;
  for (const athlete of athletes) {
    try {
      const feed = await listOwnActivities(athlete.token, {
        // Strava's `after` filter is exclusive; overlap the lower bound by a
        // second, then enforce the exact half-open window locally.
        sinceMs: window.start.getTime() - 1000,
        // A week can contain more than 100 activities for a high-volume
        // athlete. Keep paging so this summary does not silently truncate.
        maxPages: 100,
      });
      successfulFeeds += 1;
      for (const activity of feed) {
        const candidate = asWeeklyActivity(athlete, activity);
        if (!candidate) continue;
        const startMs = candidate.startDate.getTime();
        if (
          startMs >= window.start.getTime() &&
          startMs < window.end.getTime() &&
          isRunType(candidate.activityType)
        ) {
          activities.push(candidate);
        }
      }
    } catch (error) {
      assertSyncActive();
      if (error instanceof StravaRateLimitError) throw error;
      const reason = isActivityReadPermissionError(error)
        ? "activity:read permission is missing"
        : "activity feed could not be read";
      failures.push({
        athleteId: athlete.athleteId,
        name: athlete.name,
        reason,
      });
      logger.warn(
        { athleteId: athlete.athleteId, err: error },
        "Could not read an authorized athlete feed for weekly leaderboard",
      );
    }
  }

  if (successfulFeeds === 0) {
    throw new Error(
      `Could not read any authorized Strava activity feeds for the weekly leaderboard. ${failures
        .map((failure) => `${failure.name}: ${failure.reason}`)
        .join("; ")}`,
    );
  }
  return { runners: rankWeeklyActivities(activities), failures };
}

export type WeeklyClaimStatus = "claimed" | "already-claimed";

export interface WeeklyClaimResult {
  status: WeeklyClaimStatus;
  row?: WeeklyLeaderboardClaimRow;
}

export async function getWeeklyLeaderboardClaim(
  weekKey: string,
): Promise<WeeklyLeaderboardClaimRow | null> {
  const rows = await db
    .select()
    .from(weeklyLeaderboardClaimsTable)
    .where(eq(weeklyLeaderboardClaimsTable.weekKey, weekKey))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Insert exactly one claim for a local Monday key. "sending", "sent", and
 * "ambiguous" existing rows all block a second attempt.
 */
export async function claimWeeklyLeaderboard(
  window: WeeklyWindow,
): Promise<WeeklyClaimResult> {
  const inserted = await db
    .insert(weeklyLeaderboardClaimsTable)
    .values({
      weekKey: window.weekKey,
      windowStart: window.start,
      windowEnd: window.end,
      status: "sending",
    })
    .onConflictDoNothing({ target: weeklyLeaderboardClaimsTable.weekKey })
    .returning();
  if (inserted.length > 0) {
    return { status: "claimed", row: inserted[0] };
  }
  logger.warn(
    { weekKey: window.weekKey },
    "Weekly leaderboard already has a durable send claim; not retrying",
  );
  return { status: "already-claimed" };
}

export async function markWeeklyLeaderboardSent(
  weekKey: string,
  sentAt = new Date(),
): Promise<void> {
  await db
    .update(weeklyLeaderboardClaimsTable)
    .set({ status: "sent", sentAt, error: null })
    .where(
      and(
        eq(weeklyLeaderboardClaimsTable.weekKey, weekKey),
        eq(weeklyLeaderboardClaimsTable.status, "sending"),
      ),
    );
}

export async function markWeeklyLeaderboardAmbiguous(
  weekKey: string,
  error: string,
): Promise<void> {
  await db
    .update(weeklyLeaderboardClaimsTable)
    .set({ status: "ambiguous", error: error.slice(0, 1000) })
    .where(
      and(
        eq(weeklyLeaderboardClaimsTable.weekKey, weekKey),
        eq(weeklyLeaderboardClaimsTable.status, "sending"),
      ),
    );
}

export interface WeeklyRunResult {
  status: "sent" | "already-claimed" | "not-due" | "skipped";
  weekKey?: string;
}

export async function runWeeklyLeaderboard(options: {
  now?: Date;
  /** Only for isolated tests whose Slack function is a local stub. */
  allowNonProductionForTests?: boolean;
} = {}): Promise<WeeklyRunResult> {
  if (process.env.NODE_ENV !== "production" && !options.allowNonProductionForTests) {
    return { status: "skipped" };
  }
  const now = options.now ?? new Date();
  const window = getCurrentWeeklyWindow(now);
  if (!window) return { status: "not-due" };

  // A durable claim is checked before any Strava work. On restart, an
  // already-sent or ambiguous week must not trigger needless feed requests.
  if (await getWeeklyLeaderboardClaim(window.weekKey)) {
    logger.warn(
      { weekKey: window.weekKey },
      "Weekly leaderboard already has a durable send claim; not retrying",
    );
    return { status: "already-claimed", weekKey: window.weekKey };
  }

  const config = await getBotConfig();
  if (!config.slackChannelId) {
    throw new Error("No Slack channel configured for weekly leaderboard");
  }
  const slackToken = await getSlackToken();
  if (!slackToken) {
    throw new Error("Slack is not connected for weekly leaderboard");
  }

  // Collect before claiming. A failed/partial source read must not consume the
  // week, while the insert immediately before delivery prevents two instances
  // from sending the same summary.
  const collection = await collectWeeklyActivities(window);
  const claim = await claimWeeklyLeaderboard(window);
  if (claim.status === "already-claimed") {
    return { status: claim.status, weekKey: window.weekKey };
  }

  const message = buildWeeklyLeaderboardMessage(
    collection.runners,
    window,
    collection.failures,
  );
  try {
    await postSlackMessage(slackToken, config.slackChannelId, message.text, message.blocks);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    try {
      await markWeeklyLeaderboardAmbiguous(window.weekKey, reason);
    } catch (markError) {
      logger.error(
        { weekKey: window.weekKey, err: markError },
        "Could not mark failed weekly leaderboard delivery ambiguous",
      );
    }
    logger.error(
      { weekKey: window.weekKey, err: error },
      "Weekly leaderboard delivery is ambiguous; it will not be retried automatically",
    );
    throw error;
  }
  await markWeeklyLeaderboardSent(window.weekKey);
  return { status: "sent", weekKey: window.weekKey };
}

let weeklyTimer: NodeJS.Timeout | null = null;

async function weeklyTick(): Promise<void> {
  let scheduleAtNextMonday = false;
  try {
    const result = await withSyncLock(() => runWeeklyLeaderboard());
    scheduleAtNextMonday =
      result.status === "sent" ||
      result.status === "already-claimed" ||
      result.status === "not-due";
  } catch (error) {
    logger.warn({ err: error }, "Weekly leaderboard run did not complete");
  } finally {
    if (weeklyTimer) clearTimeout(weeklyTimer);
    const now = new Date();
    const delay = scheduleAtNextMonday
      ? Math.max(1_000, getNextMondayAnchor(now).end.getTime() - now.getTime())
      : WEEKLY_RETRY_MS;
    weeklyTimer = setTimeout(() => {
      void weeklyTick();
    }, delay);
  }
}

/**
 * This timer intentionally runs in-process, so the production deployment must
 * be always-on. Autoscale instances may sleep and cannot guarantee a Monday
 * delivery; the durable claim still protects against concurrent instances.
 */
export function startWeeklyLeaderboardScheduler(): void {
  if (process.env.NODE_ENV === "production" && process.env.SCHEDULER_TOKEN) {
    logger.info("External scheduler enabled; in-process weekly timer disabled");
    return;
  }
  if (process.env.NODE_ENV !== "production") {
    logger.info("Weekly leaderboard scheduler disabled outside production");
    return;
  }
  logger.warn(
    "Weekly leaderboard requires an always-on production instance; autoscale alone cannot guarantee the Monday 09:00 schedule",
  );
  if (weeklyTimer) return;
  // This immediate tick deliberately catches up the current calendar week's
  // Monday boundary when booting Tuesday-Sunday. It never walks backwards
  // through historical Monday keys.
  void weeklyTick();
}
