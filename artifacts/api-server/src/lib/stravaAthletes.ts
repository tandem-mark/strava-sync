import { eq } from "drizzle-orm";
import { db, stravaAthletesTable, type StravaAthleteRow } from "@workspace/db";
import { logger } from "./logger";
import { syncFetch } from "./syncExecution";

function oauthCreds(): { clientId: string; clientSecret: string } | null {
  const clientId = process.env.STRAVA_CLIENT_ID;
  const clientSecret = process.env.STRAVA_CLIENT_SECRET;
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

export function publicBaseUrl(): string | null {
  const domain =
    process.env.REPLIT_DOMAINS?.split(",")[0]?.trim() ||
    process.env.REPLIT_DEV_DOMAIN;
  return domain ? `https://${domain}` : null;
}

export function buildAuthorizeUrl(): string | null {
  const creds = oauthCreds();
  const base = publicBaseUrl();
  if (!creds || !base) return null;
  const params = new URLSearchParams({
    client_id: creds.clientId,
    redirect_uri: `${base}/api/strava/callback`,
    response_type: "code",
    approval_prompt: "auto",
    scope: "read,activity:read",
  });
  return `https://www.strava.com/oauth/authorize?${params.toString()}`;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_at?: number;
  athlete?: { id?: number; firstname?: string; lastname?: string };
}

/** Exchange an OAuth code and store (or update) the athlete's tokens. */
export async function exchangeCodeForAthlete(
  code: string,
): Promise<{ athleteId: string; name: string } | null> {
  const creds = oauthCreds();
  if (!creds) return null;
  const res = await syncFetch("https://www.strava.com/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      grant_type: "authorization_code",
      code,
    }),
  });
  if (!res.ok) {
    logger.warn({ status: res.status }, "Strava OAuth code exchange failed");
    return null;
  }
  const data = (await res.json()) as TokenResponse;
  if (!data.access_token || !data.refresh_token || !data.athlete?.id) {
    return null;
  }
  const athleteId = String(data.athlete.id);
  const name =
    [data.athlete.firstname, data.athlete.lastname]
      .filter(Boolean)
      .join(" ")
      .trim() || "Unknown athlete";
  const values = {
    athleteId,
    name,
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: new Date((data.expires_at ?? 0) * 1000),
  };
  await db
    .insert(stravaAthletesTable)
    .values(values)
    .onConflictDoUpdate({
      target: stravaAthletesTable.athleteId,
      set: {
        name: values.name,
        accessToken: values.accessToken,
        refreshToken: values.refreshToken,
        expiresAt: values.expiresAt,
      },
    });
  return { athleteId, name };
}

async function refreshAthleteToken(
  row: StravaAthleteRow,
): Promise<string | null> {
  const creds = oauthCreds();
  if (!creds) return null;
  const res = await syncFetch("https://www.strava.com/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
      grant_type: "refresh_token",
      refresh_token: row.refreshToken,
    }),
  });
  if (!res.ok) {
    logger.warn(
      { status: res.status, athleteId: row.athleteId },
      "Athlete token refresh failed",
    );
    // A revoked authorization comes back 400/401 — drop the athlete so we
    // stop retrying forever.
    if (res.status === 400 || res.status === 401) {
      await db
        .delete(stravaAthletesTable)
        .where(eq(stravaAthletesTable.athleteId, row.athleteId));
      logger.info(
        { athleteId: row.athleteId },
        "Removed athlete with revoked Strava authorization",
      );
    }
    return null;
  }
  const data = (await res.json()) as TokenResponse;
  if (!data.access_token) return null;
  await db
    .update(stravaAthletesTable)
    .set({
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? row.refreshToken,
      expiresAt: new Date((data.expires_at ?? 0) * 1000),
    })
    .where(eq(stravaAthletesTable.athleteId, row.athleteId));
  return data.access_token;
}

/**
 * Athlete display name in the club feed's "First L." short form, or null
 * if the athlete has not authorized. Used so webhook posts carry the same
 * name (and therefore the same dedup fingerprint) as poll posts.
 */
export async function getAthleteShortName(
  athleteId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ name: stravaAthletesTable.name })
    .from(stravaAthletesTable)
    .where(eq(stravaAthletesTable.athleteId, athleteId))
    .limit(1);
  if (!row) return null;
  return toShortName(row.name);
}

/**
 * Canonical comparison key for athlete names. Club-feed names can differ
 * from OAuth profile names in casing, punctuation, and special glyphs
 * (e.g. "Mark Mulder Ⓥ." vs "Mark Mulder V"), so comparison must be
 * aggressive: NFKC-normalize (Ⓥ -> V), lowercase, strip periods and
 * apostrophes, collapse whitespace.
 */
export function athleteNameKey(name: string): string {
  return name
    .normalize("NFKC")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "") // strip accents: Fabián -> Fabian
    .toLowerCase()
    .replace(/[.\u2019'’]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * All plausible club-feed short forms of a full name. Strava's club feed
 * displays "Firstname X." where X is the initial of the SECOND word of a
 * multi-word last name ("Mark Mulder Ⓥ" -> "Mark M.", "Fabián Gandarilla
 * López" -> "Fabián G."), but the exact split between first and last name
 * is unknown to us — so every "prefix + next-word initial" combination is
 * generated, plus the full name itself.
 */
export function athleteNameKeyVariants(fullName: string): string[] {
  const keys = new Set<string>([athleteNameKey(fullName)]);
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  for (let i = 1; i < parts.length; i++) {
    const prefix = parts.slice(0, i).join(" ");
    keys.add(athleteNameKey(`${prefix} ${parts[i]![0]}.`));
    keys.add(athleteNameKey(prefix));
  }
  return [...keys];
}

/**
 * Name keys for EVERY athlete in strava_athletes — regardless of whether
 * their token currently works. Any club-feed activity whose athlete name
 * matches one of these keys must never be posted from the club feed:
 * authorized athletes are served exclusively by the direct-feed path.
 * Includes both the full-name key and the short-form ("First L.") key,
 * since the club feed uses the short form.
 */
export async function listAuthorizedAthleteNameKeys(): Promise<Set<string>> {
  const rows = await db
    .select({ name: stravaAthletesTable.name })
    .from(stravaAthletesTable);
  const keys = new Set<string>();
  for (const row of rows) {
    for (const key of athleteNameKeyVariants(row.name)) keys.add(key);
  }
  return keys;
}

/** "Mark Mulder" -> "Mark M." (club-feed display format). */
export function toShortName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/);
  if (parts.length < 2) return fullName.trim();
  const first = parts.slice(0, -1).join(" ");
  const last = parts[parts.length - 1]!;
  return `${first} ${last[0]}.`;
}

/** Valid access token for one athlete (refreshing if needed), or null. */
export async function getAthleteToken(
  athleteId: string,
): Promise<string | null> {
  const [row] = await db
    .select()
    .from(stravaAthletesTable)
    .where(eq(stravaAthletesTable.athleteId, athleteId))
    .limit(1);
  if (!row) return null;
  if (row.expiresAt.getTime() - Date.now() > 60_000) return row.accessToken;
  return refreshAthleteToken(row);
}

export interface AthleteWithToken {
  athleteId: string;
  name: string;
  token: string;
}

export interface AthleteTokenFailure {
  athleteId: string;
  name: string;
  reason: string;
}

export interface AthleteTokenStatus {
  athletes: AthleteWithToken[];
  failures: AthleteTokenFailure[];
}

/** Whether at least one athlete authorization is stored locally. */
export async function hasStoredAthleteAuthorization(): Promise<boolean> {
  const rows = await db
    .select({ athleteId: stravaAthletesTable.athleteId })
    .from(stravaAthletesTable)
    .limit(1);
  return rows.length > 0;
}

/**
 * All stored athlete authorizations, retaining failures alongside successfully
 * refreshed tokens. Aggregators can report partial authorization failures
 * rather than silently dropping runners from their result.
 */
export async function listAthletesWithTokenStatus(): Promise<AthleteTokenStatus> {
  const rows = await db.select().from(stravaAthletesTable);
  const athletes: AthleteWithToken[] = [];
  const failures: AthleteTokenFailure[] = [];
  for (const row of rows) {
    try {
      const token =
        row.expiresAt.getTime() - Date.now() > 60_000
          ? row.accessToken
          : await refreshAthleteToken(row);
      if (token) {
        athletes.push({ athleteId: row.athleteId, name: row.name, token });
      } else {
        failures.push({
          athleteId: row.athleteId,
          name: row.name,
          reason: "authorization is expired, revoked, or could not be refreshed",
        });
      }
    } catch {
      failures.push({
        athleteId: row.athleteId,
        name: row.name,
        reason: "authorization could not be refreshed",
      });
    }
  }
  return { athletes, failures };
}

/** All authorized athletes with a currently valid token. */
export async function listAthletesWithTokens(): Promise<AthleteWithToken[]> {
  const rows = await db.select().from(stravaAthletesTable);
  const out: AthleteWithToken[] = [];
  for (const row of rows) {
    const token =
      row.expiresAt.getTime() - Date.now() > 60_000
        ? row.accessToken
        : await refreshAthleteToken(row);
    if (token) out.push({ athleteId: row.athleteId, name: row.name, token });
  }
  return out;
}
