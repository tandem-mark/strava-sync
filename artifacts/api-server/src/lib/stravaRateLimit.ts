import { eq } from "drizzle-orm";
import { db, syncStateTable } from "@workspace/db";

export class StravaRateLimitError extends Error {
  constructor(public retryAt: Date) {
    super(`Strava rate limit: retry after ${retryAt.toISOString()}`);
  }
}

export function rateLimitReset(headers: Headers, now = Date.now()): Date {
  // Strava's short window resets at each quarter hour; daily quota at UTC midnight.
  let reset = (Math.floor(now / 900_000) + 1) * 900_000 + 5_000;
  for (const prefix of ["x-readratelimit", "x-ratelimit"]) {
    const limits = headers.get(`${prefix}-limit`)?.split(",").map(Number);
    const usage = headers.get(`${prefix}-usage`)?.split(",").map(Number);
    if (limits?.[1] && usage && usage[1]! >= limits[1]) {
      reset = Math.max(reset, (Math.floor(now / 86_400_000) + 1) * 86_400_000 + 5_000);
    }
  }
  const retry = headers.get("retry-after");
  if (retry) {
    const parsed = /^\d+$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry);
    if (Number.isFinite(parsed)) reset = Math.max(reset, parsed);
  }
  return new Date(reset);
}

export async function checkStravaCooldown(): Promise<void> {
  const [state] = await db.select().from(syncStateTable).where(eq(syncStateTable.key, "strava-quota"));
  if (state?.retryAfter && state.retryAfter.getTime() > Date.now()) {
    throw new StravaRateLimitError(state.retryAfter);
  }
}

export async function recordStravaRateLimit(headers: Headers): Promise<never> {
  const retryAfter = rateLimitReset(headers);
  await db.insert(syncStateTable).values({ key: "strava-quota", retryAfter })
    .onConflictDoUpdate({ target: syncStateTable.key, set: { retryAfter } });
  throw new StravaRateLimitError(retryAfter);
}
