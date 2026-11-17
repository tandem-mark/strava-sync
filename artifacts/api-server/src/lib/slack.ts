import { getConnectorToken } from "./connections";
import { syncFetch } from "./syncExecution";

export class SlackDeliveryUncertainError extends Error {
  constructor() { super("Slack delivery could not be confirmed; do not automatically resend"); }
}

export async function getSlackToken(): Promise<string | null> {
  return getConnectorToken(["slack"]);
}

async function slackApi(
  token: string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  let data: Record<string, unknown>;
  try {
    const res = await syncFetch(`https://slack.com/api/${method}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify(params),
    });
    if (!res.ok) throw new SlackDeliveryUncertainError();
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    throw new SlackDeliveryUncertainError();
  }
  if (!data.ok) {
    throw new Error(`Slack API ${method} failed: ${String(data.error)}`);
  }
  return data;
}

export interface SlackChannelInfo {
  id: string;
  name: string;
  isPrivate: boolean;
}

export async function listSlackChannels(
  token: string,
): Promise<SlackChannelInfo[]> {
  const channels: SlackChannelInfo[] = [];
  let cursor: string | undefined;
  do {
    const res = await fetch(
      `https://slack.com/api/conversations.list?types=public_channel&exclude_archived=true&limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const data = (await res.json()) as {
      ok: boolean;
      error?: string;
      channels?: Array<{ id: string; name: string; is_private: boolean }>;
      response_metadata?: { next_cursor?: string };
    };
    if (!data.ok) {
      throw new Error(`Slack API conversations.list failed: ${data.error}`);
    }
    for (const c of data.channels ?? []) {
      channels.push({ id: c.id, name: c.name, isPrivate: c.is_private });
    }
    cursor = data.response_metadata?.next_cursor || undefined;
  } while (cursor);
  channels.sort((a, b) => a.name.localeCompare(b.name));
  return channels;
}

export async function postSlackMessage(
  token: string,
  channelId: string,
  text: string,
  blocks?: unknown[],
): Promise<void> {
  await slackApi(token, "chat.postMessage", {
    channel: channelId,
    text,
    ...(blocks ? { blocks } : {}),
    unfurl_links: false,
  });
}
