import { timingSafeEqual } from "node:crypto";
import { Router, type IRouter } from "express";
import { getDb, requireAuth, requireRole } from "../lib/session";
import {
  pruneExpiredAuthRows,
  pruneExpiredRateLimitBuckets,
  pruneUnverifiedAccounts,
} from "../lib/rate-limit-prune";

// Prompt J Run 2 follow-up, Task 10 (C3): the daily rate-limit prune,
// triggerable over HTTP so a scheduled job (Vercel Cron) or an operator can
// run it. Admin-only. Deletes expired auth_rate_limits buckets only — a
// live bucket is never deleted (see lib/rate-limit-prune.ts).
// Required deployment step: run daily; see
// docs/rate-limit-prune-runbook-2026-11-29.md.
//
// Prompt J Run 4 follow-up (C3 residual + N5 + N1): the runbook's
// preferred trigger never worked as documented — Vercel Cron invokes GET
// only, and this POST endpoint needs an Admin session a cron cannot hold.
// The working trigger is the GET endpoint below: no Admin session, guarded
// instead by a cron secret, wired to a "crons" entry in
// artifacts/renova/vercel.json (the frontend project rewrites /api/* to
// the api-server). The same run now also prunes expired auth sessions /
// tokens (N5) and unverified accounts older than 72h (N1), so one daily
// run closes all three growth paths. The POST endpoint stays for manual
// runs and runs the same three prunes.
const router: IRouter = Router();

// The cron secret: RENOVA_CRON_SECRET (set in the api-server Vercel
// project by the owner — see the runbook) or CRON_SECRET (the value Vercel
// auto-provisions for projects with crons and sends as the Bearer token on
// cron invocations). Either value is accepted, so the owner sets one
// value in one place and the cron sends it. If neither is configured the
// endpoint refuses outright — fail closed, never an open prune.
export function isValidCronSecret(
  request: {
    get(name: string): string | undefined;
  },
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const expected =
    env.RENOVA_CRON_SECRET?.trim() || env.CRON_SECRET?.trim() || "";
  if (!expected) return false;
  const headerSecret = request.get("x-renova-cron-secret")?.trim();
  const authorization = request.get("authorization")?.trim();
  const bearer =
    authorization?.toLowerCase().startsWith("bearer ") ?
      authorization.slice("bearer ".length).trim()
    : undefined;
  const provided = headerSecret || bearer;
  if (!provided) return false;
  const left = Buffer.from(expected);
  const right = Buffer.from(provided);
  return left.length === right.length && timingSafeEqual(left, right);
}

async function runAllPrunes() {
  const database = getDb();
  const rateLimits = await pruneExpiredRateLimitBuckets(database);
  const authRows = await pruneExpiredAuthRows(database);
  const accounts = await pruneUnverifiedAccounts(database);
  return {
    deletedRateLimitBuckets: rateLimits.deleted,
    deletedExpiredSessions: authRows.deletedSessions,
    deletedExpiredTokens: authRows.deletedTokens,
    deletedUnverifiedAccounts: accounts.deleted,
    notice:
      "Deleted expired rate-limit buckets, expired auth sessions/tokens, and unverified accounts older than 72h only; live rows are never deleted.",
  };
}

router.post(
  "/admin/rate-limits/prune",
  requireAuth(),
  requireRole("ADMIN"),
  async (_req, res, next) => {
    try {
      return res.json(await runAllPrunes());
    } catch (e) {
      return next(e);
    }
  },
);

// Prompt J Run 4 follow-up (C3 residual): the scheduled trigger Vercel
// Cron can actually call. GET only (Cron invokes GET), no Admin session —
// the cron secret is the only authentication, and the endpoint refuses
// with the same 503 whether the secret is unconfigured or wrong, so a
// prober learns nothing about which it is. The cron entry lives in
// artifacts/renova/vercel.json ("crons": daily 03:00 UTC); the runbook
// records the owner steps (set RENOVA_CRON_SECRET in the api-server
// Vercel project, confirm the cron is listed in the Vercel dashboard).
// Nothing about this endpoint claims the cron is running — the dashboard
// check in the runbook is the proof, and until Aditi confirms it there
// the prune is manual-only (POST above, or the operator script).
router.get("/admin/rate-limits/prune-cron", async (request, res, next) => {
  try {
    if (!isValidCronSecret(request))
      return res.status(503).json({
        error: "Scheduled prune is not configured",
        code: "CRON_SECRET_UNAVAILABLE",
      });
    return res.json(await runAllPrunes());
  } catch (e) {
    return next(e);
  }
});
export default router;
