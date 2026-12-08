import { and, eq, isNull, lt } from "drizzle-orm";
import {
  authRateLimits,
  authSessions,
  authTokens,
  users,
  type AppDb,
} from "@workspace/db";
import { AUTH_RATE_LIMIT_POLICIES } from "./auth-rate-limit";

// Prompt J Run 2 follow-up, Task 10 (C3): auth_rate_limits is never pruned.
// A repo-wide grep finds no cleanup job, cron, scheduler, setInterval,
// pg_cron or vercel.json cron for it. Growth is ~1,440 rows/day from the
// global bucket alone (~525k/year), and the single
// STANDARD_REQUEST_GLOBAL row serializes all limiter upserts. This module
// is the prune; the daily trigger is the GET cron endpoint in
// routes/rate-limit-maintenance.ts (GET /admin/rate-limits/prune-cron,
// cron-secret-guarded — Vercel Cron invokes GET only and cannot hold an
// Admin session, so the old runbook's POST-to-an-admin-endpoint path could
// never run), wired to a "crons" entry in artifacts/renova/vercel.json
// (the frontend project rewrites /api/* to the api-server) and documented
// in docs/rate-limit-prune-runbook-2026-11-29.md. The POST admin endpoint
// stays for manual runs, and the operator script in
// lib/db/scripts/prune-rate-limits.mjs stays as the operator fallback.
// Do NOT shard the global bucket as the primary fix — it changes limit
// semantics; pruning alone closes the growth.
//
// Prompt J Run 4 follow-up — the same trigger also runs the two other
// expiry sweeps that had no trigger at all:
//   * N5: expired authSessions/authTokens rows were never swept (their
//     deletes were per-user revocation/rotation only); retention is a
//     counting-only dry-run (deletedRows: 0). Expired rows are unusable
//     (expiry is enforced on read), so this is storage hygiene, not a
//     security exposure — but every dormant user leaves ~1 stale session
//     plus expired tokens behind forever without it.
//   * N1 (Option B element): unverified accounts never expired, so a
//     pre-registration squat persisted until an admin intervened. An
//     unverified account older than 72h is deleted (the user row, and
//     the organisation/membership/profile/token/attestation rows cascade
//     from it). An unverified user cannot have created anything else —
//     login requires isActive + emailVerifiedAt — so no restrict
//     reference can block the delete. The victim's recovery does not
//     wait 72h: re-registering with a squatted-but-unverified email
//     reclaims it immediately (see routes/auth.ts), and forgot-password
//     sends a re-verification code for an unverified account.
export const UNVERIFIED_ACCOUNT_TTL_MS = 72 * 60 * 60 * 1000;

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

// Prompt J Run 4 follow-up (N5): delete expired auth sessions and auth
// tokens. Only expired rows: a live session or a live token is never
// touched, and expiry is already enforced on read, so deleting an expired
// row changes no live behaviour. Used tokens are deleted too once expired
// — they are dead either way.
export async function pruneExpiredAuthRows(
  database: AppDb,
  now = new Date(),
): Promise<{ deletedSessions: number; deletedTokens: number }> {
  const deletedSessions = await database
    .delete(authSessions)
    .where(lt(authSessions.expiresAt, now))
    .returning({ id: authSessions.id });
  const deletedTokens = await database
    .delete(authTokens)
    .where(lt(authTokens.expiresAt, now))
    .returning({ id: authTokens.id });
  return {
    deletedSessions: deletedSessions.length,
    deletedTokens: deletedTokens.length,
  };
}

// Prompt J Run 4 follow-up (N1): delete accounts still unverified after
// the TTL. Only accounts that were never verified (emailVerifiedAt null)
// and never activated (isActive false) — a verified account is never
// touched, however old it is. The organisation, membership, society /
// professional profile, verification token and attestation rows cascade
// from the user row (onDelete: cascade in the schema); the audit row for
// the original registration survives with actorUserId set to null
// (onDelete: set null), so the registration itself stays attributed in
// the trail. Returns how many accounts were deleted.
export async function pruneUnverifiedAccounts(
  database: AppDb,
  now = new Date(),
): Promise<{ deleted: number }> {
  const cutoff = new Date(now.getTime() - UNVERIFIED_ACCOUNT_TTL_MS);
  const deleted = await database
    .delete(users)
    .where(
      and(
        eq(users.isActive, false),
        isNull(users.emailVerifiedAt),
        lt(users.createdAt, cutoff),
      ),
    )
    .returning({ id: users.id });
  return { deleted: deleted.length };
}
