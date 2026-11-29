import { Router, type IRouter } from "express";
import { getDb, requireAuth, requireRole } from "../lib/session";
import { pruneExpiredRateLimitBuckets } from "../lib/rate-limit-prune";

// Prompt J Run 2 follow-up, Task 10 (C3): the daily rate-limit prune,
// triggerable over HTTP so a scheduled job (Vercel Cron) or an operator can
// run it. Admin-only. Deletes expired auth_rate_limits buckets only — a
// live bucket is never deleted (see lib/rate-limit-prune.ts).
// Required deployment step: run daily; see
// docs/rate-limit-prune-runbook-2026-11-29.md.
const router: IRouter = Router();
router.post(
  "/admin/rate-limits/prune",
  requireAuth(),
  requireRole("ADMIN"),
  async (_req, res, next) => {
    try {
      const result = await pruneExpiredRateLimitBuckets(getDb());
      return res.json({
        ...result,
        notice:
          "Deleted expired rate-limit buckets only; live buckets are never deleted.",
      });
    } catch (e) {
      return next(e);
    }
  },
);
export default router;
