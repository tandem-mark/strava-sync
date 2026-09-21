import { createHmac, timingSafeEqual } from "node:crypto";

export const WEEKLY_LEADERBOARD_TEST_PATH =
  "/api/admin/weekly-leaderboard/test";
export const WEEKLY_LEADERBOARD_TEST_AUTH_MAX_AGE_SECONDS = 120;
export const WEEKLY_LEADERBOARD_TEST_AUTH_MAX_FUTURE_SECONDS = 30;

const PURPOSE = "weekly-leaderboard-test-send:v1";
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SIGNATURE_PATTERN = /^[0-9a-f]{64}$/;

function deriveSigningKey(sessionSecret: string): Buffer {
  return createHmac("sha256", sessionSecret).update(PURPOSE).digest();
}

export function weeklyLeaderboardTestSigningPayload(
  timestamp: string,
  requestId: string,
): string {
  return `POST\n${WEEKLY_LEADERBOARD_TEST_PATH}\n${timestamp}\n${requestId}`;
}

export function signWeeklyLeaderboardTestRequest(
  sessionSecret: string,
  timestamp: string,
  requestId: string,
): string {
  if (!sessionSecret) throw new Error("SESSION_SECRET is required");
  return createHmac("sha256", deriveSigningKey(sessionSecret))
    .update(weeklyLeaderboardTestSigningPayload(timestamp, requestId))
    .digest("hex");
}

export type WeeklyLeaderboardTestAuthResult =
  | { ok: true; requestId: string; requestedAt: Date }
  | { ok: false; reason: "invalid" | "expired" };

export function verifyWeeklyLeaderboardTestRequest(options: {
  sessionSecret: string;
  timestamp: string | undefined;
  requestId: string | undefined;
  signature: string | undefined;
  now?: Date;
}): WeeklyLeaderboardTestAuthResult {
  const { sessionSecret, timestamp, requestId, signature } = options;
  if (
    !sessionSecret ||
    !timestamp ||
    !/^[0-9]+$/.test(timestamp) ||
    !requestId ||
    !UUID_PATTERN.test(requestId) ||
    !signature ||
    !SIGNATURE_PATTERN.test(signature)
  ) {
    return { ok: false, reason: "invalid" };
  }

  const requestedSeconds = Number(timestamp);
  if (!Number.isSafeInteger(requestedSeconds)) {
    return { ok: false, reason: "invalid" };
  }
  const nowSeconds = Math.floor((options.now ?? new Date()).getTime() / 1000);
  const age = nowSeconds - requestedSeconds;
  if (
    age > WEEKLY_LEADERBOARD_TEST_AUTH_MAX_AGE_SECONDS ||
    age < -WEEKLY_LEADERBOARD_TEST_AUTH_MAX_FUTURE_SECONDS
  ) {
    return { ok: false, reason: "expired" };
  }

  const expected = Buffer.from(
    signWeeklyLeaderboardTestRequest(sessionSecret, timestamp, requestId),
    "hex",
  );
  const supplied = Buffer.from(signature, "hex");
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return { ok: false, reason: "invalid" };
  }
  return {
    ok: true,
    requestId,
    requestedAt: new Date(requestedSeconds * 1000),
  };
}