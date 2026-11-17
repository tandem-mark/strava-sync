import { getConnectorToken } from "./connections";
import { logger } from "./logger";
import { syncFetch } from "./syncExecution";
import { checkStravaCooldown, recordStravaRateLimit } from "./stravaRateLimit";

// Cached access token obtained via refresh-token flow (secrets fallback)
let cachedEnvToken: { token: string; expiresAt: number } | null = null;

async function getEnvStravaToken(): Promise<string | null> {
  const clientId = process.env.STRAVA_CLIENT_ID;
  const clientSecret = process.env.STRAVA_CLIENT_SECRET;
  const refreshToken = process.env.STRAVA_REFRESH_TOKEN;
  if (!clientId || !clientSecret || !refreshToken) return null;

  if (cachedEnvToken && Date.now() < cachedEnvToken.expiresAt - 60_000) {
    return cachedEnvToken.token;
  }

  try {
    const res = await syncFetch("https://www.strava.com/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      }),
    });
    if (!res.ok) {
      logger.warn(
        { status: res.status },
        "Strava token refresh via secrets failed",
      );
      return null;
    }
    const data = (await res.json()) as {
      access_token?: string;
      expires_at?: number;
    };
    if (!data.access_token) return null;
    cachedEnvToken = {
      token: data.access_token,
      expiresAt: data.expires_at ? data.expires_at * 1000 : Date.now() + 30 * 60 * 1000,
    };
    return cachedEnvToken.token;
  } catch (err) {
    logger.warn({ err }, "Strava token refresh via secrets errored");
    return null;
  }
}

export async function getStravaToken(): Promise<string | null> {
  const connectorToken = await getConnectorToken(["strava-web", "strava"]);
  if (connectorToken) return connectorToken;
  return getEnvStravaToken();
}

const STRAVA_API = "https://www.strava.com/api/v3";

export const NO_INDIVIDUAL_AUTHORIZATION_ERROR =
  "Individual Strava authorization is required before syncing activities.";

/**
 * The server integration token is optional. Every athlete who has completed
 * the app's OAuth flow contributes a token that can be polled independently.
 */
export function getAvailableStravaTokens(
  serverToken: string | null,
  athleteTokens: readonly string[],
): Set<string> {
  const tokens = new Set(athleteTokens);
  if (serverToken) tokens.add(serverToken);
  return tokens;
}

export function requireAvailableStravaTokens(
  serverToken: string | null,
  athleteTokens: readonly string[],
): Set<string> {
  const tokens = getAvailableStravaTokens(serverToken, athleteTokens);
  if (tokens.size === 0) {
    throw new Error(NO_INDIVIDUAL_AUTHORIZATION_ERROR);
  }
  return tokens;
}

async function stravaGet<T>(token: string, path: string): Promise<T> {
  await checkStravaCooldown();
  const res = await syncFetch(`${STRAVA_API}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 429) await recordStravaRateLimit(res.headers);
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Strava API ${path} failed (${res.status}): ${body.slice(0, 300)}`);
  }
  return (await res.json()) as T;
}

/**
 * Strava returns this error when an athlete authorized the app without
 * granting the activity:read scope. Keep it distinct from a transient API
 * failure so status can tell the athlete exactly how to recover.
 */
export function isActivityReadPermissionError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes("/athlete/activities") &&
    /activity:read(?:_permission)?/i.test(message)
  );
}

export interface StravaClubInfo {
  id: string;
  name: string;
  memberCount: number | null;
}

export async function listAthleteClubs(
  token: string,
): Promise<StravaClubInfo[]> {
  const clubs = await stravaGet<
    Array<{ id: number; name: string; member_count?: number }>
  >(token, "/athlete/clubs?per_page=100");
  return clubs.map((c) => ({
    id: String(c.id),
    name: c.name,
    memberCount: c.member_count ?? null,
  }));
}

export interface ClubActivity {
  /** Activity IDs are present on individually authorized athlete feeds. */
  stravaActivityId?: string | null;
  athleteName: string;
  activityName: string;
  activityType: string;
  distanceMeters: number;
  movingTimeSeconds: number;
  elapsedTimeSeconds: number;
  elevationGainMeters: number;
  /** Encoded route polyline, when supplied by the athlete feed. */
  polyline?: string | null;
  /** Activity start time, when supplied by the athlete feed. */
  startDate?: Date | null;
}

export interface AthleteProfile {
  id: string;
  firstname: string;
  lastname: string;
}

export async function getAthleteProfile(token: string): Promise<AthleteProfile> {
  const a = await stravaGet<{
    id: number;
    firstname?: string;
    lastname?: string;
  }>(token, "/athlete");
  return {
    id: String(a.id),
    firstname: a.firstname ?? "",
    lastname: a.lastname ?? "",
  };
}

export interface OwnActivity {
  id: number;
  name: string;
  activityType: string;
  distanceMeters: number;
  movingTimeSeconds: number;
  elapsedTimeSeconds: number;
  elevationGainMeters: number;
  /** Activity start time (UTC), used to enforce the posting delay. */
  startDate: Date | null;
  polyline: string | null;
}

/** Recent activities of the authenticated athlete — these DO include IDs. */
export async function listOwnActivities(
  token: string,
  options: { sinceMs?: number; perPage?: number; maxPages?: number } = {},
): Promise<OwnActivity[]> {
  const perPage = options.perPage ?? 100;
  const afterParam = options.sinceMs
    ? `&after=${Math.floor(options.sinceMs / 1000)}`
    : "";
  const maxPages = options.maxPages ?? 10;
  const activities: OwnActivity[] = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const raw = await stravaGet<
      Array<{
        id: number;
        name?: string;
        type?: string;
        sport_type?: string;
        distance?: number;
        moving_time?: number;
        elapsed_time?: number;
        total_elevation_gain?: number;
        start_date?: string;
        map?: { summary_polyline?: string };
      }>
    >(token, `/athlete/activities?page=${page}&per_page=${perPage}${afterParam}`);
    activities.push(
      ...raw.map((a) => ({
        id: a.id,
        name: a.name ?? "",
        activityType: a.sport_type ?? a.type ?? "Workout",
        distanceMeters: a.distance ?? 0,
        movingTimeSeconds: a.moving_time ?? 0,
        elapsedTimeSeconds: a.elapsed_time ?? 0,
        elevationGainMeters: a.total_elevation_gain ?? 0,
        startDate: a.start_date ? new Date(a.start_date) : null,
        polyline: a.map?.summary_polyline || null,
      })),
    );
    if (raw.length < perPage) return activities;
  }
  throw new Error("Strava activity pagination limit reached; sync cursor was not advanced");
}

export interface DetailedActivity {
  id: number;
  athleteName: string;
  activityName: string;
  activityType: string;
  distanceMeters: number;
  movingTimeSeconds: number;
  elapsedTimeSeconds: number;
  elevationGainMeters: number;
  polyline: string | null;
}

export async function getActivityById(
  token: string,
  activityId: string,
): Promise<DetailedActivity> {
  const a = await stravaGet<{
    id: number;
    name?: string;
    type?: string;
    sport_type?: string;
    distance?: number;
    moving_time?: number;
    elapsed_time?: number;
    total_elevation_gain?: number;
    athlete?: { firstname?: string; lastname?: string };
    map?: { summary_polyline?: string; polyline?: string };
  }>(token, `/activities/${encodeURIComponent(activityId)}`);
  return {
    id: a.id,
    athleteName:
      [a.athlete?.firstname, a.athlete?.lastname].filter(Boolean).join(" ").trim() ||
      "Unknown athlete",
    activityName: a.name ?? "Untitled activity",
    activityType: a.sport_type ?? a.type ?? "Workout",
    distanceMeters: a.distance ?? 0,
    movingTimeSeconds: a.moving_time ?? 0,
    elapsedTimeSeconds: a.elapsed_time ?? 0,
    elevationGainMeters: a.total_elevation_gain ?? 0,
    polyline: a.map?.polyline || a.map?.summary_polyline || null,
  };
}
