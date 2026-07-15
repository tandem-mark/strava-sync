import { getConnectorToken } from "./connections";

export async function getStravaToken(): Promise<string | null> {
  return getConnectorToken(["strava-web", "strava"]);
}

const STRAVA_API = "https://www.strava.com/api/v3";

async function stravaGet<T>(token: string, path: string): Promise<T> {
  const res = await fetch(`${STRAVA_API}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Strava API ${path} failed (${res.status}): ${body.slice(0, 300)}`);
  }
  return (await res.json()) as T;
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
  athleteName: string;
  activityName: string;
  activityType: string;
  distanceMeters: number;
  movingTimeSeconds: number;
  elapsedTimeSeconds: number;
  elevationGainMeters: number;
}

interface RawClubActivity {
  athlete?: { firstname?: string; lastname?: string };
  name?: string;
  type?: string;
  sport_type?: string;
  distance?: number;
  moving_time?: number;
  elapsed_time?: number;
  total_elevation_gain?: number;
}

export async function getClubActivities(
  token: string,
  clubId: string,
  perPage = 50,
): Promise<ClubActivity[]> {
  const raw = await stravaGet<RawClubActivity[]>(
    token,
    `/clubs/${encodeURIComponent(clubId)}/activities?page=1&per_page=${perPage}`,
  );
  return raw.map((a) => ({
    athleteName: [a.athlete?.firstname, a.athlete?.lastname]
      .filter(Boolean)
      .join(" ")
      .trim() || "Unknown athlete",
    activityName: a.name ?? "Untitled activity",
    activityType: a.sport_type ?? a.type ?? "Workout",
    distanceMeters: a.distance ?? 0,
    movingTimeSeconds: a.moving_time ?? 0,
    elapsedTimeSeconds: a.elapsed_time ?? 0,
    elevationGainMeters: a.total_elevation_gain ?? 0,
  }));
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
  };
}
