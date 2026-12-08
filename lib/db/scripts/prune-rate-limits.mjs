// Rate-limit prune — Prompt J Run 2 follow-up, Task 10 (C3).
//
// Operator-only script. Deletes expired auth_rate_limits buckets (the
// rate-limit table is otherwise never pruned — ~1,440 rows/day from the
// global bucket alone, ~525k/year). It is NOT run by any build, deploy or
// test. Run it DAILY (cron) — it is a required deployment step; see
// docs/rate-limit-prune-runbook-2026-11-29.md.
//
// Prompt J Run 4 follow-up (N5 + N1): the same run also deletes expired
// auth sessions / tokens and accounts still unverified after 72h — the
// same three prunes the GET cron endpoint runs. Keep the three deletes
// in sync with artifacts/api-server/src/lib/rate-limit-prune.ts.
//
// Safety: it deletes only rows whose window started more than 7 days ago.
// 7 days is the longest rate-limit window in
// artifacts/api-server/src/lib/auth-rate-limit.ts (AUTH_RATE_LIMIT_POLICIES:
// PRIVACY_STATUS is 7 days, the status-token TTL from B7; FEASIBILITY_CREATE
// and FEASIBILITY_DOCUMENT are 24h; every other window is shorter), so a
// live bucket is never deleted. If a longer window is ever added to the
// policies, raise the interval here to match it. Auth sessions/tokens are
// deleted only once expired (expiry is enforced on read, so deleting an
// expired row changes no live behaviour). Accounts are deleted only when
// still unverified (is_active false, email_verified_at null) and created
// more than 72h ago — a verified account is never touched.
//
// Usage (operator's machine, connection string from the Neon console):
//   DATABASE_URL_UNPOOLED=<redacted> node ./scripts/prune-rate-limits.mjs
//
// The script never prints the connection string. On success it prints only
// how many rows were deleted in each category.
import pg from "pg";

const { Pool } = pg;

// Keep in sync with the longest windowMs in AUTH_RATE_LIMIT_POLICIES.
// (7 days = the PRIVACY_STATUS window, the status-token TTL from B7.)
const LONGEST_WINDOW_HOURS = 7 * 24;
// Keep in sync with UNVERIFIED_ACCOUNT_TTL_MS in
// artifacts/api-server/src/lib/rate-limit-prune.ts (72h).
const UNVERIFIED_ACCOUNT_TTL_HOURS = 72;

export async function pruneRateLimits(client) {
  const { rowCount } = await client.query(
    `DELETE FROM auth_rate_limits WHERE window_started_at < now() - ($1::int * interval '1 hour')`,
    [LONGEST_WINDOW_HOURS],
  );
  return { deleted: rowCount ?? 0 };
}

export async function pruneExpiredAuthRows(client) {
  const sessions = await client.query(
    `DELETE FROM auth_sessions WHERE expires_at < now()`,
  );
  const tokens = await client.query(
    `DELETE FROM auth_tokens WHERE expires_at < now()`,
  );
  return {
    deletedSessions: sessions.rowCount ?? 0,
    deletedTokens: tokens.rowCount ?? 0,
  };
}

export async function pruneUnverifiedAccounts(client) {
  const { rowCount } = await client.query(
    `DELETE FROM users WHERE is_active = false AND email_verified_at IS NULL AND created_at < now() - ($1::int * interval '1 hour')`,
    [UNVERIFIED_ACCOUNT_TTL_HOURS],
  );
  return { deleted: rowCount ?? 0 };
}

const isEntrypoint =
  process.argv[1] &&
  new URL(import.meta.url).pathname === process.argv[1];
if (isEntrypoint) {
  try {
    const connectionString = process.env.DATABASE_URL_UNPOOLED;
    if (!connectionString)
      throw new Error(
        "DATABASE_URL_UNPOOLED is required (from the Neon console; never paste it in chat)",
      );
    const pool = new Pool({
      connectionString,
      max: 1,
      connectionTimeoutMillis: 15_000,
    });
    try {
      const client = await pool.connect();
      try {
        const rateLimits = await pruneRateLimits(client);
        const authRows = await pruneExpiredAuthRows(client);
        const accounts = await pruneUnverifiedAccounts(client);
        console.log(
          `Pruned ${rateLimits.deleted} expired rate-limit bucket(s), ` +
            `${authRows.deletedSessions} expired auth session(s), ` +
            `${authRows.deletedTokens} expired auth token(s), ` +
            `${accounts.deleted} unverified account(s) older than 72h.`,
        );
      } finally {
        client.release();
      }
    } finally {
      await pool.end();
    }
  } catch (error) {
    console.error(
      `Rate-limit prune failed: ${error instanceof Error ? error.message : "unknown error"}`,
    );
    process.exitCode = 1;
  }
}
