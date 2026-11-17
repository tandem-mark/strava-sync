# External scheduling on Autoscale

The scheduler must call production, not the development preview. No database copy
or Strava credentials are needed outside production.

## Activate

1. Create a random password of at least 32 characters in a password manager.
   Save it as `SCHEDULER_TOKEN` in Replit Secrets, available in production.
   Never paste it into chat, a URL, or source code. Do not reuse SESSION_SECRET.
2. Prepare a job at https://console.cron-job.org/ (or another trusted HTTP scheduler):
   - URL: `https://tandem-run-club.replit.app/api/scheduler/sync`
   - Method: **POST**
   - Schedule: **every 10 minutes**, all hours/days (`*/10 * * * *`)
   - Custom header name: `Authorization`
   - Header value: `Bearer YOUR_SCHEDULER_TOKEN` (replace the placeholder privately)
   - No request body. No query parameters.
   - Timeout: **30 seconds**.
   - Enable failure, recovery, and automatic-disable email notifications.
   - Keep the job disabled until publishing is complete.
3. Publish. Review the schema addition (`sync_state`); do **not** overwrite
   production data with development data.
4. Enable the external job and use its **Run now** action once. This is a real
   production sync: eligible runs go to the configured official Slack channel,
   and a due/unclaimed weekly recap may also be sent. It is not a test-channel preview.
5. Confirm the response and subsequent execution history, and verify Run Sync's
   last-check time advances without visiting the dashboard.

**Important:** when `SCHEDULER_TOKEN` exists in production, internal run and weekly
timers are disabled. Publishing without activating the external job will leave
automatic syncing stopped. Manual Force Sync still works.

## Behavior

- Requests await work rather than starting detached background tasks. Network calls
  have 10-second deadlines inside a 25-second execution budget (leave room for cold
  starts within the scheduler's 30-second timeout).
- A PostgreSQL session lock prevents manual, timer and external run-sync overlap.
  A crashed process releases its lock when the connection closes.
- Production bot settings still control pause, destination, and interval. Keep the
  external cadence at least as frequent as that interval. Small arrival jitter is allowed.
- Each athlete keeps a durable cursor with a 48-hour overlap. Failed feeds retain
  their cursor; manual narrow lookbacks do not erase automatic catch-up progress.
  Initial migration bootstraps from the last poll or 48 hours when no history exists.
- The 30-minute post-run delay is preserved.
- Strava 429s persist an application-wide cooldown: next quarter-hour, or UTC midnight
  when daily quota is exhausted, respecting longer Retry-After values.
- Weekly recap uses the existing Berlin Monday 09:00 window and durable send claims.
  It runs first, then regular sync; an already-claimed week does not fetch feeds again.
- Uncertain Slack deliveries are not automatically resent, to avoid duplicates.
  Review server logs before manually recovering them.

## Responses and monitoring

- `completed`: sync finished; counts and weekly outcome included.
- `not-due`: a recent scheduler call already completed.
- `busy`: another sync holds the database lock.
- `paused`: polling disabled or no Slack destination.
- `rate-limited`: deliberately waiting for Strava; `retryAt` and Retry-After supplied.
- HTTP 401: header/token mismatch.
- HTTP 403: wrong environment (development).
- HTTP 503: missing/short secret, timeout, or failed work; check logs.

Quota cooldown is HTTP 200 so a long daily quota wait does not automatically disable
the external job. Check its response history for repeated rate-limited states.
cron-job.org can disable jobs after repeated failures; keep disable notifications enabled.
This setup does not guarantee exact execution times or eliminate Strava outages.
If jobs repeatedly time out as the club grows, add smaller batches or a durable queue
rather than increasing HTTP runtime beyond the scheduler limit.

## Costs and privacy

cron-job.org documents its service as free, supports custom headers and POST,
and uses a 30-second timeout: https://cron-job.org/en/faq/
Replit Autoscale and database usage remain billable; recurring requests increase
usage compared with a sleeping app. The external service stores the dedicated
scheduler token, not athlete or Slack credentials. Revoke by rotating/removing it.
