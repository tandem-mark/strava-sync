import { Router, type IRouter } from "express";
import { validSchedulerToken } from "../lib/schedulerAuth";
import { runScheduledSync } from "../services/scheduledSync";
import { SyncBusyError } from "../lib/syncExecution";
import { StravaRateLimitError } from "../lib/stravaRateLimit";
import { RunScheduledSyncResponse } from "@workspace/api-zod";

const router: IRouter = Router();
router.post("/scheduler/sync", async (req, res): Promise<void> => {
  if (process.env.NODE_ENV !== "production") {
    res.status(403).json({ error: "Scheduler is production-only" }); return;
  }
  if (!process.env.SCHEDULER_TOKEN || process.env.SCHEDULER_TOKEN.length < 32) {
    res.status(503).json({ error: "Scheduler secret is not configured" }); return;
  }
  if (!validSchedulerToken(req.get("authorization"), process.env.SCHEDULER_TOKEN)) {
    res.status(401).json({ error: "Unauthorized" }); return;
  }
  try {
    res.json(RunScheduledSyncResponse.parse(await runScheduledSync()));
  } catch (error) {
    if (error instanceof SyncBusyError) {
      res.json({ status: "busy" }); return;
    }
    if (error instanceof StravaRateLimitError) {
      res.setHeader("Retry-After", Math.max(1, Math.ceil((error.retryAt.getTime() - Date.now()) / 1000)));
      res.json({ status: "rate-limited", retryAt: error.retryAt.toISOString() }); return;
    }
    req.log.error({ err: error }, "External scheduler sync failed");
    res.status(503).json({ error: "Sync failed; retry on the next scheduled interval" });
  }
});
export default router;
