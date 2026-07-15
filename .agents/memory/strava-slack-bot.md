---
name: Strava→Slack bot constraints
description: Non-obvious Strava/Slack API constraints behind the club-runs bot design
---

- Strava's club activities endpoint returns NO activity IDs — dedup must use a content fingerprint (athlete name + activity name + distance + moving/elapsed time). Webhook-sourced runs insert the same fingerprint to prevent double-posting.
- Strava webhooks only fire for athletes who individually authorized the app; polling is the primary delivery mechanism. **Why:** club-level events don't exist in Strava's push API. **How to apply:** never rely on the webhook alone for club feeds.
- Strava auth uses the user's own API app via secrets (STRAVA_CLIENT_ID/SECRET/REFRESH_TOKEN, refresh-token flow); the user prefers this over the Replit Strava connector. Connector token is still tried first if it ever gets connected.
- Slack message enrichment (Strava link + route-map thumbnail) needs an activity ID: available from webhook events, and for poll-path runs only via matching the club feed against the authorized athlete's own /athlete/activities (name+distance+times). Only the token owner's runs can be enriched this way — other club members' runs stay plain. Map PNGs are self-rendered (polyline → SVG → sharp) at a public endpoint that must only serve activities already recorded as posted, with rate limiting — the server's Strava token could otherwise leak arbitrary athletes' routes.
- Strava allows only ONE push subscription per API app. The server self-registers at startup (list → delete mismatched → create against `https://<first REPLIT_DOMAINS entry>/api/strava/webhook`), so the subscription auto-repoints from dev to prod on deploy. **How to apply:** never hardcode the callback URL or register manually — startup handles it idempotently.
- The Slack connector's token lacks groups:read — conversations.list must request `types=public_channel` only, or it fails with missing_scope.
