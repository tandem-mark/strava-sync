import { logger } from "../lib/logger";
import { STRAVA_VERIFY_TOKEN } from "../routes/stravaWebhook";

const STRAVA_API = "https://www.strava.com/api/v3";

interface PushSubscription {
  id: number;
  callback_url: string;
}

function getCredentials(): { clientId: string; clientSecret: string } | null {
  const clientId = process.env.STRAVA_CLIENT_ID;
  const clientSecret = process.env.STRAVA_CLIENT_SECRET;
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

export function getPublicWebhookUrl(): string | null {
  const domains = process.env.REPLIT_DOMAINS;
  const domain = domains?.split(",")[0]?.trim();
  if (!domain) return null;
  return `https://${domain}/api/strava/webhook`;
}

async function listSubscriptions(
  clientId: string,
  clientSecret: string,
): Promise<PushSubscription[]> {
  const params = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
  });
  const res = await fetch(`${STRAVA_API}/push_subscriptions?${params}`);
  if (!res.ok) {
    throw new Error(
      `Strava list subscriptions failed (${res.status}): ${(await res.text()).slice(0, 300)}`,
    );
  }
  return (await res.json()) as PushSubscription[];
}

async function deleteSubscription(
  clientId: string,
  clientSecret: string,
  id: number,
): Promise<void> {
  const params = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
  });
  const res = await fetch(`${STRAVA_API}/push_subscriptions/${id}?${params}`, {
    method: "DELETE",
  });
  if (!res.ok && res.status !== 204) {
    throw new Error(
      `Strava delete subscription ${id} failed (${res.status}): ${(await res.text()).slice(0, 300)}`,
    );
  }
}

async function createSubscription(
  clientId: string,
  clientSecret: string,
  callbackUrl: string,
): Promise<PushSubscription> {
  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    callback_url: callbackUrl,
    verify_token: STRAVA_VERIFY_TOKEN,
  });
  const res = await fetch(`${STRAVA_API}/push_subscriptions`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) {
    throw new Error(
      `Strava create subscription failed (${res.status}): ${(await res.text()).slice(0, 300)}`,
    );
  }
  return (await res.json()) as PushSubscription;
}

export interface EnsureResult {
  status: "created" | "already-registered" | "skipped";
  callbackUrl?: string;
  reason?: string;
}

// Idempotent: Strava allows a single subscription per API application, so we
// keep it pointed at this app's current public URL (recreating it if the URL
// changed, e.g. after the first production deploy).
export async function ensureWebhookSubscription(): Promise<EnsureResult> {
  const creds = getCredentials();
  if (!creds) {
    return {
      status: "skipped",
      reason: "STRAVA_CLIENT_ID/STRAVA_CLIENT_SECRET not configured",
    };
  }
  const callbackUrl = getPublicWebhookUrl();
  if (!callbackUrl) {
    return { status: "skipped", reason: "No public domain available" };
  }

  const existing = await listSubscriptions(creds.clientId, creds.clientSecret);
  const match = existing.find((s) => s.callback_url === callbackUrl);
  if (match) {
    return { status: "already-registered", callbackUrl };
  }
  for (const sub of existing) {
    logger.info(
      { id: sub.id, callbackUrl: sub.callback_url },
      "Removing stale Strava webhook subscription",
    );
    await deleteSubscription(creds.clientId, creds.clientSecret, sub.id);
  }
  const created = await createSubscription(
    creds.clientId,
    creds.clientSecret,
    callbackUrl,
  );
  logger.info(
    { id: created.id, callbackUrl },
    "Strava webhook subscription created",
  );
  return { status: "created", callbackUrl };
}

export async function ensureWebhookSubscriptionSafe(): Promise<void> {
  try {
    const result = await ensureWebhookSubscription();
    logger.info({ result }, "Strava webhook subscription check complete");
  } catch (err) {
    logger.warn(
      { err },
      "Strava webhook subscription registration failed (polling remains active)",
    );
  }
}
