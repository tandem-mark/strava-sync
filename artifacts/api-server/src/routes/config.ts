import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { db, botConfigTable } from "@workspace/db";
import { UpdateConfigBody } from "@workspace/api-zod";
import { getBotConfig } from "../services/config";
import { reschedulePoller } from "../services/poller";

const router: IRouter = Router();

function serialize(row: Awaited<ReturnType<typeof getBotConfig>>) {
  return {
    stravaClubId: row.stravaClubId,
    stravaClubName: row.stravaClubName,
    slackChannelId: row.slackChannelId,
    slackChannelName: row.slackChannelName,
    runsOnly: row.runsOnly,
    pollingEnabled: row.pollingEnabled,
    pollIntervalMinutes: row.pollIntervalMinutes,
  };
}

router.get("/config", async (_req, res) => {
  const config = await getBotConfig();
  res.json(serialize(config));
});

router.put("/config", async (req, res) => {
  const parsed = UpdateConfigBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid input" });
    return;
  }
  await getBotConfig();
  const updated = await db
    .update(botConfigTable)
    .set({ ...parsed.data, updatedAt: new Date() })
    .where(eq(botConfigTable.id, 1))
    .returning();
  reschedulePoller();
  res.json(serialize(updated[0]!));
});

export default router;
