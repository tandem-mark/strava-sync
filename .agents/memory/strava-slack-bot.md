---
name: Strava→Slack bot constraints
description: Non-obvious Strava/Slack API constraints behind the club-runs bot design
---

- Strava's club activities endpoint returns NO activity IDs — dedup must use a content fingerprint (athlete name + activity name + distance + moving/elapsed time). Webhook-sourced runs insert the same fingerprint to prevent double-posting.
- Strava webhooks only fire for athletes who individually authorized the app; polling is the primary delivery mechanism. **Why:** club-level events don't exist in Strava's push API. **How to apply:** never rely on the webhook alone for club feeds.
- Strava auth here uses the user's own API app via secrets (STRAVA_CLIENT_ID/SECRET/REFRESH_TOKEN, refresh-token flow) — the user dismissed the Replit Strava connector three times. Connector token is still tried first if it ever gets connected.
- Strava allows only ONE push subscription per API app. The server self-registers at startup (list → delete mismatched → create against `https://<first REPLIT_DOMAINS entry>/api/strava/webhook`), so the subscription auto-repoints from dev to prod on deploy. **How to apply:** never hardcode the callback URL or register manually — startup handles it idempotently.
- The Slack connector's token lacks groups:read — conversations.list must request `types=public_channel` only, or it fails with missing_scope.
