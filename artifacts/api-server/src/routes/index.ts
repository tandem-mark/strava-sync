import { Router, type IRouter } from "express";
import healthRouter from "./health";
import configRouter from "./config";
import statusRouter from "./status";
import postsRouter from "./posts";
import integrationsRouter from "./integrations";
import stravaWebhookRouter from "./stravaWebhook";

const router: IRouter = Router();

router.use(healthRouter);
router.use(configRouter);
router.use(statusRouter);
router.use(postsRouter);
router.use(integrationsRouter);
router.use(stravaWebhookRouter);

export default router;
