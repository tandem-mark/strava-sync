import { logger } from "../lib/logger";

// The webhook delivery path has been removed: instant posting left runners no
// time to rename the default Strava activity title before it landed in Slack.
// This module now only cleans up any previously registered push subscription
// at startup so Strava stops sending events to the removed endpoint.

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

/** Delete any leftover Strava push subscriptions (webhook path removed). */
export async function removeWebhookSubscriptionsSafe(): Promise<void> {
  try {
    const creds = getCredentials();
    if (!creds) return;
    const existing = await listSubscriptions(creds.clientId, creds.clientSecret);
    for (const sub of existing) {
      logger.info(
        { id: sub.id, callbackUrl: sub.callback_url },
        "Removing obsolete Strava webhook subscription",
      );
      await deleteSubscription(creds.clientId, creds.clientSecret, sub.id);
    }
  } catch (err) {
    logger.warn({ err }, "Strava webhook subscription cleanup failed");
  }
}
