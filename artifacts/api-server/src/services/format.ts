import type { ClubActivity } from "../lib/strava";

function formatDistance(meters: number): string {
  return `${(meters / 1000).toFixed(2)} km`;
}

function formatDuration(totalSeconds: number): string {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function formatPace(meters: number, seconds: number): string | null {
  if (meters < 100 || seconds <= 0) return null;
  // Round total seconds first, then split — avoids results like "5:60".
  const secPerKm = Math.round(seconds / (meters / 1000));
  const m = Math.floor(secPerKm / 60);
  const s = secPerKm % 60;
  return `${m}:${String(s).padStart(2, "0")} /km`;
}

function publicBaseUrl(): string | null {
  const domain =
    process.env.REPLIT_DOMAINS?.split(",")[0]?.trim() ||
    process.env.REPLIT_DEV_DOMAIN;
  return domain ? `https://${domain}` : null;
}

export function buildSlackMessage(activity: ClubActivity): {
  text: string;
  blocks: unknown[];
} {
  const distance = formatDistance(activity.distanceMeters);
  const duration = formatDuration(activity.movingTimeSeconds);
  const pace = formatPace(activity.distanceMeters, activity.movingTimeSeconds);
  const elevation =
    activity.elevationGainMeters > 0
      ? `${Math.round(activity.elevationGainMeters)} m elevation`
      : null;

  const statParts = [distance, duration];
  if (pace) statParts.push(pace);
  if (elevation) statParts.push(elevation);
  if (activity.startDate) {
    // <!date> renders in each reader's local timezone.
    const epoch = Math.floor(activity.startDate.getTime() / 1000);
    const fallback = activity.startDate.toUTCString();
    statParts.push(
      `<!date^${epoch}^{date_short_pretty} at {time}|${fallback}>`,
    );
  }

  const text = `${activity.athleteName} just logged a ${activity.activityType.toLowerCase()}: ${activity.activityName} — ${statParts.join(" | ")}`;

  // Link + map thumbnail are only possible when we know the activity ID
  // Direct athlete polling includes the activity ID used in the Strava link.
  const activityUrl = activity.stravaActivityId
    ? `https://www.strava.com/activities/${activity.stravaActivityId}`
    : null;
  const base = publicBaseUrl();
  // Only attach a map when we actually have a route — Slack validates
  // image URLs at post time and rejects the whole message otherwise.
  const mapUrl =
    activity.stravaActivityId && base && activity.polyline
      ? `${base}/api/map/${activity.stravaActivityId}.png`
      : null;

  const titleText = activityUrl
    ? `:athletic_shoe: *${activity.athleteName}* just logged a ${activity.activityType.toLowerCase()}\n*<${activityUrl}|${activity.activityName}>*`
    : `:athletic_shoe: *${activity.athleteName}* just logged a ${activity.activityType.toLowerCase()}\n*${activity.activityName}*`;

  const blocks: unknown[] = [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: titleText,
      },
    },
    {
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: statParts.join("  •  "),
        },
      ],
    },
  ];

  if (mapUrl) {
    blocks.push({
      type: "image",
      image_url: mapUrl,
      alt_text: `Route map for ${activity.activityName}`,
    });
  }

  if (activityUrl) {
    blocks.push({
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `<${activityUrl}|View on Strava →>`,
        },
      ],
    });
  }

  return { text, blocks };
}
