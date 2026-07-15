import { Router, type IRouter } from "express";
import { getSlackToken, listSlackChannels } from "../lib/slack";
import { getStravaToken, listAthleteClubs } from "../lib/strava";

const router: IRouter = Router();

router.get("/slack/channels", async (_req, res) => {
  const token = await getSlackToken();
  if (!token) {
    res.status(400).json({ error: "Slack is not connected" });
    return;
  }
  try {
    res.json(await listSlackChannels(token));
  } catch (err) {
    res
      .status(400)
      .json({ error: err instanceof Error ? err.message : String(err) });
  }
});

router.get("/strava/clubs", async (_req, res) => {
  const token = await getStravaToken();
  if (!token) {
    res.status(400).json({ error: "Strava is not connected" });
    return;
  }
  try {
    res.json(await listAthleteClubs(token));
  } catch (err) {
    res
      .status(400)
      .json({ error: err instanceof Error ? err.message : String(err) });
  }
});

export default router;
