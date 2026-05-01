import { Router, type IRouter } from "express";
import healthRouter from "./health";
import scansRouter from "./scans";
import meRouter from "./me";
import githubOauthRouter from "./github-oauth";

const router: IRouter = Router();

router.use(healthRouter);
router.use(scansRouter);
router.use(meRouter);
router.use(githubOauthRouter);

export default router;
