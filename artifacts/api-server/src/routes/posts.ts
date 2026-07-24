import { Router, type IRouter } from "express";
import { desc, sql, gte } from "drizzle-orm";
import { db, postedRunsTable } from "@workspace/db";
import { ListPostsQueryParams } from "@workspace/api-zod";

const router: IRouter = Router();

router.get("/posts", async (req, res) => {
  const parsed = ListPostsQueryParams.safeParse(req.query);
  const limit = parsed.success && parsed.data.limit ? parsed.data.limit : 30;
  const rows = await db
    .select()
    .from(postedRunsTable)
    .orderBy(desc(postedRunsTable.postedAt), desc(postedRunsTable.id))
    .limit(limit);
  res.json(
    rows.map((r) => ({
      id: r.id,
      athleteName: r.athleteName,
      activityName: r.activityName,
      activityType: r.activityType,
      distanceMeters: r.distanceMeters,
      movingTimeSeconds: r.movingTimeSeconds,
      elapsedTimeSeconds: r.elapsedTimeSeconds,
      elevationGainMeters: r.elevationGainMeters,
      source: r.source,
      startDate: r.startDate ? r.startDate.toISOString() : null,
      postedAt: r.postedAt.toISOString(),
    })),
  );
});

router.get("/posts/summary", async (_req, res) => {
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const [totals] = await db
    .select({
      totalPosted: sql<number>`count(*)::int`,
      totalDistanceMeters: sql<number>`coalesce(sum(${postedRunsTable.distanceMeters}), 0)::float`,
      totalMovingTimeSeconds: sql<number>`coalesce(sum(${postedRunsTable.movingTimeSeconds}), 0)::int`,
      distinctAthletes: sql<number>`count(distinct ${postedRunsTable.athleteName})::int`,
    })
    .from(postedRunsTable);
  const [recent] = await db
    .select({ postedLast7Days: sql<number>`count(*)::int` })
    .from(postedRunsTable)
    .where(gte(postedRunsTable.postedAt, sevenDaysAgo));
  res.json({
    totalPosted: totals?.totalPosted ?? 0,
    totalDistanceMeters: totals?.totalDistanceMeters ?? 0,
    totalMovingTimeSeconds: totals?.totalMovingTimeSeconds ?? 0,
    distinctAthletes: totals?.distinctAthletes ?? 0,
    postedLast7Days: recent?.postedLast7Days ?? 0,
  });
});

export default router;
