import { lt } from "drizzle-orm";
import { authRateLimits, type AppDb } from "@workspace/db";
import { AUTH_RATE_LIMIT_POLICIES } from "./auth-rate-limit";

// Prompt J Run 2 follow-up, Task 10 (C3): auth_rate_limits is never pruned.
// A repo-wide grep finds no cleanup job, cron, scheduler, setInterval,
// pg_cron or vercel.json cron for it. Growth is ~1,440 rows/day from the
// global bucket alone (~525k/year), and the single
// STANDARD_REQUEST_GLOBAL row serializes all limiter upserts. This module
// is the prune; the daily trigger is the admin endpoint in
// routes/rate-limit-maintenance.ts and the operator script in
// lib/db/scripts/prune-rate-limits.mjs, documented as a required
// deployment step in docs/rate-limit-prune-runbook-2026-11-29.md.
// Do NOT shard the global bucket as the primary fix — it changes limit
// semantics; pruning alone closes the growth.

// The longest rate-limit window in the policies. A bucket is expired only
// once its whole window has passed; using the longest window as the cutoff
// guarantees a live bucket is never deleted. Shorter-window buckets are
// kept for up to 7d after expiry (the current longest window, PRIVACY_STATUS)
// and pruned on a later run — safe, and the table stays bounded because
// every bucket ages out within a week.
export function rateLimitPruneCutoff(now = new Date()): Date {
  const maxWindowMs = Math.max(
    ...Object.values(AUTH_RATE_LIMIT_POLICIES).map((policy) => policy.windowMs),
  );
  return new Date(now.getTime() - maxWindowMs);
}

// Delete expired rate-limit buckets. Returns how many rows were deleted.
// Never deletes a live bucket (see rateLimitPruneCutoff).
export async function pruneExpiredRateLimitBuckets(
  database: AppDb,
  now = new Date(),
): Promise<{ deleted: number }> {
  const deleted = await database
    .delete(authRateLimits)
    .where(lt(authRateLimits.windowStartedAt, rateLimitPruneCutoff(now)))
    .returning({ id: authRateLimits.id });
  return { deleted: deleted.length };
}
