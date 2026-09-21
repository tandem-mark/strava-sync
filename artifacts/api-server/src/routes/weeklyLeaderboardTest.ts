import { Router, type IRouter } from "express";
import { TestSendWeeklyLeaderboardResponse } from "@workspace/api-zod";
import { verifyWeeklyLeaderboardTestRequest } from "../lib/weeklyLeaderboardTestAuth";
import { runWeeklyLeaderboardTestSend } from "../services/weeklyLeaderboardTestSend";

const router: IRouter = Router();

function singleHeader(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

router.post(
  "/admin/weekly-leaderboard/test",
  async (req, res): Promise<void> => {
    if (process.env.NODE_ENV !== "production") {
      res.status(403).json({ error: "Endpoint is production-only" });
      return;
    }
    const sessionSecret = process.env.SESSION_SECRET;
    if (!sessionSecret) {
      req.log.error("SESSION_SECRET is unavailable for leaderboard test auth");
      res.status(500).json({ error: "Server authentication is unavailable" });
      return;
    }
    if (
      (req.headers["content-length"] !== undefined &&
        req.headers["content-length"] !== "0") ||
      req.headers["transfer-encoding"] !== undefined
    ) {
      res.status(400).json({ error: "Request body is not accepted" });
      return;
    }

    const auth = verifyWeeklyLeaderboardTestRequest({
      sessionSecret,
      timestamp: singleHeader(req.headers["x-leaderboard-timestamp"]),
      requestId: singleHeader(req.headers["x-leaderboard-request-id"]),
      signature: singleHeader(req.headers["x-leaderboard-signature"]),
    });
    if (!auth.ok) {
      res.status(401).json({
        error:
          auth.reason === "expired"
            ? "Signed request has expired"
            : "Invalid signed request",
      });
      return;
    }

    let result;
    try {
      result = await runWeeklyLeaderboardTestSend(auth);
    } catch (error) {
      req.log.error(
        { requestId: auth.requestId, err: error },
        "Weekly leaderboard test send failed",
      );
      res.status(500).json({
        error:
          "Test delivery failed and this request ID will not be retried",
      });
      return;
    }
    if (result.status === "already-claimed") {
      res.status(409).json({ error: "Request ID was already claimed" });
      return;
    }
    if (result.status === "no-window") {
      res.status(409).json({ error: "No current weekly window exists" });
      return;
    }
    res.json(TestSendWeeklyLeaderboardResponse.parse(result));
  },
);

export default router;