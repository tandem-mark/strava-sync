import { Router, type IRouter } from "express";
import { logger } from "../lib/logger";
import {
  buildAuthorizeUrl,
  exchangeCodeForAthlete,
} from "../lib/stravaAthletes";

const router: IRouter = Router();

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function resultPage(title: string, body: string): string {
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title}</title>
  <style>
    body { font-family: -apple-system, system-ui, sans-serif; background: #f6f7f9; margin: 0;
           display: flex; align-items: center; justify-content: center; min-height: 100vh; }
    .card { background: #fff; border-radius: 12px; padding: 40px 48px; max-width: 440px;
            box-shadow: 0 4px 24px rgba(0,0,0,.08); text-align: center; }
    h1 { font-size: 22px; margin: 0 0 12px; }
    p { color: #555; line-height: 1.5; margin: 0; }
    .accent { color: #fc4c02; }
  </style>
</head>
<body><div class="card"><h1>${title}</h1><p>${body}</p></div></body>
</html>`;
}

// Shareable link: sends a clubmate to Strava's consent screen.
router.get("/strava/authorize", (_req, res) => {
  const url = buildAuthorizeUrl();
  if (!url) {
    res
      .status(503)
      .send(
        resultPage(
          "Not available",
          "Strava authorization is not configured on this server.",
        ),
      );
    return;
  }
  res.redirect(url);
});

// Strava redirects back here after consent.
router.get("/strava/callback", async (req, res) => {
  const code = typeof req.query.code === "string" ? req.query.code : null;
  const error = typeof req.query.error === "string" ? req.query.error : null;
  if (error || !code) {
    res
      .status(400)
      .send(
        resultPage(
          "Authorization cancelled",
          "No worries — nothing was connected. You can close this tab.",
        ),
      );
    return;
  }
  try {
    const athlete = await exchangeCodeForAthlete(code);
    if (!athlete) {
      res
        .status(502)
        .send(
          resultPage(
            "Something went wrong",
            "Strava did not accept the authorization. Please try the link again.",
          ),
        );
      return;
    }
    logger.info(athlete, "Clubmate authorized Strava");
    res.send(
      resultPage(
        "You're connected! 🎉",
        `Thanks, <strong class="accent">${escapeHtml(athlete.name)}</strong>. Your Strava account is connected. With activity access granted, your future runs can be synced to Slack with a Strava link and route map. Runs are held for 30 minutes after finishing so you can edit their titles. You can close this tab.`,
      ),
    );
  } catch (err) {
    logger.warn({ err }, "Strava OAuth callback failed");
    res
      .status(500)
      .send(
        resultPage(
          "Something went wrong",
          "Please try the authorization link again in a moment.",
        ),
      );
  }
});

export default router;
